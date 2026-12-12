// 3.6 True No-Reload Speed Control on LG webOS via MSE ISO-BMFF (moof/tfdt/trun)
// timestamp retiming + pure-JS WSOLA pitch-preserving audio time-stretching +
// transition countdown HUD.
// Strictly ES5 / Chromium 38-47 safe. No inset, flex gap, clamp(), or backdrop-filter.

import { configRead, configChangeEmitter } from "../config.js";
import { isWebOS } from "../shared/webos.js";
import { getCurrentVideo, onVideoChange } from "../shared/playerLifecycle.js";
import { scheduleTimeout, scheduleInterval } from "../shared/scheduler.js";

var MIN_RATE = 0.25;
var MAX_RATE = 4.0;
var UINT32_MOD = 4294967296;
var HUD_ELEMENT_ID = "axo-webos-speed-hud";
var HUD_STYLE_ID = "axo-webos-speed-hud-style";

var initialized = false;
var hookInstalled = false;
var activeRate = 1.0;
var origAppendBuffer = null;
var patchedSourceBufferProto = null;
var unsubscribers = [];
var configListener = null;
var hudHideTimer = null;
var hudTickStop = null;
var wsolaPipeline = null;

function clampRate(rate) {
  var r = Number(rate);
  if (!isFinite(r) || r <= 0) return 1.0;
  if (r < MIN_RATE) return MIN_RATE;
  if (r > MAX_RATE) return MAX_RATE;
  return r;
}

function isFeatureEnabled(opts) {
  var o = opts || {};
  var readCfg = typeof o.configRead === "function" ? o.configRead : configRead;
  var cfgVal;
  try {
    cfgVal = readCfg("enableWebosNoReloadSpeed");
  } catch (e) {
    cfgVal = undefined;
  }
  var enabledInConfig = cfgVal === undefined ? true : !!cfgVal;
  if (!enabledInConfig) return false;
  if (o.forceEnable === true) return true;
  return typeof isWebOS === "function" ? !!isWebOS(o.window, o.navigator) : false;
}

// ---------------------------------------------------------------------------
// 1. ISO-BMFF (moof / traf / tfhd / tfdt / trun) Timestamp Retimer
// ---------------------------------------------------------------------------

export function createRetimerState(initialTimescale) {
  var ts =
    typeof initialTimescale === "number" && isFinite(initialTimescale) && initialTimescale > 0
      ? Math.floor(initialTimescale)
      : 90000;
  return {
    timescale: ts,
    lastRate: 1.0,
    baseTime: null,
    scaledDecodeTime: null,
    lastRawEndTime: null,
    lastScaledEndTime: null,
    firstCts: null,
    segmentCount: 0,
    hasRetimed: false,
    tracks: Object.create ? Object.create(null) : {},
  };
}

function getTrackState(state, trackId, fallbackTimescale) {
  var key = String(trackId);
  if (!state.tracks) {
    state.tracks = Object.create ? Object.create(null) : {};
  }
  if (!Object.prototype.hasOwnProperty.call(state.tracks, key)) {
    state.tracks[key] = {
      trackId: trackId,
      timescale: fallbackTimescale || state.timescale || 90000,
      defaultSampleDuration: 0,
      baseTime: null,
      lastRawTfdt: null,
      lastRawEndTime: null,
      scaledDecodeTime: null,
      lastScaledEndTime: null,
      firstCts: null,
      lastRate: 1.0,
    };
  }
  return state.tracks[key];
}

function readFourCC(bytes, offset) {
  var c0 = bytes[offset];
  var c1 = bytes[offset + 1];
  var c2 = bytes[offset + 2];
  var c3 = bytes[offset + 3];
  if (
    c0 < 0x20 || c0 > 0x7e ||
    c1 < 0x20 || c1 > 0x7e ||
    c2 < 0x20 || c2 > 0x7e ||
    c3 < 0x20 || c3 > 0x7e
  ) {
    return null;
  }
  return String.fromCharCode(c0, c1, c2, c3);
}

function readUint64BE(view, offset) {
  var hi = view.getUint32(offset, false);
  var lo = view.getUint32(offset + 4, false);
  return hi * UINT32_MOD + lo;
}

function writeUint64BE(view, offset, value) {
  var v = value < 0 ? 0 : Math.floor(value);
  var hi = Math.floor(v / UINT32_MOD);
  var lo = v - hi * UINT32_MOD;
  view.setUint32(offset, hi >>> 0, false);
  view.setUint32(offset + 4, lo >>> 0, false);
}

function readBoxHeader(view, bytes, offset, end) {
  if (offset + 8 > end) return null;
  var size32 = view.getUint32(offset, false);
  var type = readFourCC(bytes, offset + 4);
  if (!type) return null;
  var headerSize = 8;
  var size = size32;
  if (size32 === 1) {
    if (offset + 16 > end) return null;
    size = readUint64BE(view, offset + 8);
    headerSize = 16;
  } else if (size32 === 0) {
    size = end - offset;
  }
  if (!isFinite(size) || size < headerSize || offset + size > end) {
    return null;
  }
  return {
    type: type,
    offset: offset,
    size: size,
    headerSize: headerSize,
    payloadStart: offset + headerSize,
    end: offset + size,
  };
}

function parseInitTimescale(view, bytes, start, end, state) {
  var pos = start;
  while (pos < end) {
    var box = readBoxHeader(view, bytes, pos, end);
    if (!box) return;
    if (box.type === "moov" || box.type === "trak" || box.type === "mdia") {
      parseInitTimescale(view, bytes, box.payloadStart, box.end, state);
    } else if (box.type === "mdhd" && box.size >= box.headerSize + 16) {
      var ver = bytes[box.payloadStart];
      var tsOffset = ver === 1 ? box.payloadStart + 20 : box.payloadStart + 12;
      if (tsOffset + 4 <= box.end) {
        var ts = view.getUint32(tsOffset, false);
        if (ts > 0) state.timescale = ts;
      }
    }
    pos = box.end;
  }
}

function retimeTraf(view, bytes, trafStart, trafEnd, rate, state) {
  var tfhdBox = null;
  var tfdtBox = null;
  var trunBoxes = [];
  var pos = trafStart;

  while (pos < trafEnd) {
    var child = readBoxHeader(view, bytes, pos, trafEnd);
    if (!child) return false;
    if (child.type === "tfhd") tfhdBox = child;
    else if (child.type === "tfdt") tfdtBox = child;
    else if (child.type === "trun") trunBoxes.push(child);
    pos = child.end;
  }

  var trackId = 1;
  var rawDefaultDur = 0;
  var defaultDurOffset = -1;

  if (tfhdBox && tfhdBox.payloadStart + 8 <= tfhdBox.end) {
    var tfFlags =
      (bytes[tfhdBox.payloadStart + 1] << 16) |
      (bytes[tfhdBox.payloadStart + 2] << 8) |
      bytes[tfhdBox.payloadStart + 3];
    trackId = view.getUint32(tfhdBox.payloadStart + 4, false);
    var p = tfhdBox.payloadStart + 8;
    if (tfFlags & 0x000001) p += 8; // base_data_offset
    if (tfFlags & 0x000002) p += 4; // sample_description_index
    if (tfFlags & 0x000008) {
      if (p + 4 <= tfhdBox.end) {
        defaultDurOffset = p;
        rawDefaultDur = view.getUint32(p, false);
      }
      p += 4;
    }
  }

  var trackState = getTrackState(state, trackId, state.timescale);
  if (rawDefaultDur > 0) {
    trackState.defaultSampleDuration = rawDefaultDur;
  }
  var effectiveDefaultDur = rawDefaultDur || trackState.defaultSampleDuration || 0;

  // Scale tfhd default_sample_duration if present
  if (defaultDurOffset !== -1 && rawDefaultDur > 0) {
    var scaledDefDur = Math.max(1, Math.round(rawDefaultDur / rate));
    view.setUint32(defaultDurOffset, scaledDefDur >>> 0, false);
  }

  // Parse and retime tfdt (version 0: uint32, version 1: uint64)
  var rawTfdt = null;
  var tfdtVersion = 0;
  var tfdtValOffset = -1;
  if (tfdtBox && tfdtBox.payloadStart + 8 <= tfdtBox.end) {
    tfdtVersion = bytes[tfdtBox.payloadStart];
    tfdtValOffset = tfdtBox.payloadStart + 4;
    if (tfdtVersion === 1) {
      if (tfdtValOffset + 8 <= tfdtBox.end) {
        rawTfdt = readUint64BE(view, tfdtValOffset);
      }
    } else {
      rawTfdt = view.getUint32(tfdtValOffset, false);
    }
  }

  var newTfdt = rawTfdt;
  if (rawTfdt !== null) {
    var timescale = trackState.timescale || state.timescale || 90000;
    var isFirst = trackState.baseTime === null || trackState.lastScaledEndTime === null;
    var isDiscontinuity =
      !isFirst &&
      (rawTfdt < trackState.lastRawTfdt ||
        rawTfdt - trackState.lastRawEndTime > timescale * 10);

    if (isFirst || isDiscontinuity) {
      trackState.baseTime = rawTfdt;
      newTfdt = rawTfdt;
    } else {
      var gapRaw = rawTfdt - trackState.lastRawEndTime;
      var scaledGap = gapRaw === 0 ? 0 : Math.round(gapRaw / rate);
      newTfdt = trackState.lastScaledEndTime + scaledGap;
      if (newTfdt < 0) newTfdt = 0;
    }

    if (tfdtVersion === 1) {
      writeUint64BE(view, tfdtValOffset, newTfdt);
    } else {
      var clamped32 = newTfdt > 0xffffffff ? 0xffffffff : Math.floor(newTfdt);
      view.setUint32(tfdtValOffset, clamped32 >>> 0, false);
    }
  }

  // Retime trun sample durations and composition time offsets (first_cts)
  var totalRawDur = 0;
  var totalScaledDur = 0;
  var firstCts = newTfdt !== null ? newTfdt : 0;
  var firstSampleSeen = false;

  for (var t = 0; t < trunBoxes.length; t++) {
    var trun = trunBoxes[t];
    if (trun.payloadStart + 8 > trun.end) continue;
    var trunVer = bytes[trun.payloadStart];
    var trFlags =
      (bytes[trun.payloadStart + 1] << 16) |
      (bytes[trun.payloadStart + 2] << 8) |
      bytes[trun.payloadStart + 3];
    var sampleCount = view.getUint32(trun.payloadStart + 4, false);

    var cur = trun.payloadStart + 8;
    if (trFlags & 0x000001) cur += 4; // data_offset
    if (trFlags & 0x000004) cur += 4; // first_sample_flags

    var hasDur = !!(trFlags & 0x000100);
    var hasSize = !!(trFlags & 0x000200);
    var hasFlags = !!(trFlags & 0x000400);
    var hasCto = !!(trFlags & 0x000800);

    var entryStride =
      (hasDur ? 4 : 0) + (hasSize ? 4 : 0) + (hasFlags ? 4 : 0) + (hasCto ? 4 : 0);
    if (cur + sampleCount * entryStride > trun.end) {
      return false;
    }

    // Error-diffused duration scaling keeps sum(scaled) === round(sum(raw) / rate)
    var cumRaw = 0;
    var cumScaled = 0;

    for (var s = 0; s < sampleCount; s++) {
      if (hasDur) {
        var rawDur = view.getUint32(cur, false);
        cumRaw += rawDur;
        var targetCumScaled = Math.round(cumRaw / rate);
        var scaledDur = targetCumScaled - cumScaled;
        if (rawDur > 0 && scaledDur < 1) scaledDur = 1;
        cumScaled += scaledDur;
        view.setUint32(cur, scaledDur >>> 0, false);
        cur += 4;
      } else {
        cumRaw += effectiveDefaultDur;
        cumScaled += effectiveDefaultDur > 0 ? Math.max(1, Math.round(effectiveDefaultDur / rate)) : 0;
      }

      if (hasSize) cur += 4;
      if (hasFlags) cur += 4;

      if (hasCto) {
        var rawCto = trunVer === 0 ? view.getUint32(cur, false) : view.getInt32(cur, false);
        var scaledCto = Math.round(rawCto / rate);
        if (trunVer === 0) {
          if (scaledCto < 0) scaledCto = 0;
          view.setUint32(cur, scaledCto >>> 0, false);
        } else {
          view.setInt32(cur, scaledCto | 0, false);
        }
        if (!firstSampleSeen && newTfdt !== null) {
          firstCts = newTfdt + scaledCto;
          firstSampleSeen = true;
        }
        cur += 4;
      } else if (!firstSampleSeen && newTfdt !== null) {
        firstCts = newTfdt;
        firstSampleSeen = true;
      }
    }

    totalRawDur += cumRaw;
    totalScaledDur += cumScaled;
  }

  if (rawTfdt !== null) {
    trackState.lastRawTfdt = rawTfdt;
    trackState.lastRawEndTime = rawTfdt + totalRawDur;
    trackState.scaledDecodeTime = newTfdt;
    trackState.lastScaledEndTime = newTfdt + totalScaledDur;
    trackState.firstCts = firstCts;
    trackState.lastRate = rate;

    // Mirror onto top-level state for easy inspection & single-track callers
    state.baseTime = trackState.baseTime;
    state.scaledDecodeTime = newTfdt;
    state.lastRawEndTime = trackState.lastRawEndTime;
    state.lastScaledEndTime = trackState.lastScaledEndTime;
    state.firstCts = firstCts;
    state.lastRate = rate;
    state.segmentCount++;
    state.hasRetimed = true;
  }

  return true;
}

/**
 * Retimes ISO-BMFF media segments (moof/traf/tfhd/tfdt/trun) for targetRate while
 * preserving continuous monotonic tfdt & first_cts timeline across rate changes.
 * Non-ISO-BMFF buffers (e.g. WebM/EBML) or buffers without moof pass through untouched.
 */
export function retimeIsoBmffSegment(buffer, targetRate, state) {
  if (!buffer) return buffer;
  var rate = clampRate(targetRate);
  var st = state || createRetimerState();

  var isView = typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView && ArrayBuffer.isView(buffer);
  var srcBytes;
  if (isView) {
    srcBytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } else if (typeof ArrayBuffer !== "undefined" && buffer instanceof ArrayBuffer) {
    srcBytes = new Uint8Array(buffer);
  } else {
    return buffer;
  }

  if (srcBytes.byteLength < 8) return buffer;

  // Quick validation of top-level ISO-BMFF boxes before copying
  var srcView = new DataView(srcBytes.buffer, srcBytes.byteOffset, srcBytes.byteLength);
  var pos = 0;
  var hasMoof = false;
  var hasMoov = false;
  var boxCount = 0;

  while (pos < srcBytes.byteLength) {
    var box = readBoxHeader(srcView, srcBytes, pos, srcBytes.byteLength);
    if (!box) {
      // Not valid ISO-BMFF (e.g., WebM EBML header 0x1A45DFA3 or truncated chunk)
      return buffer;
    }
    if (box.type === "moof") hasMoof = true;
    else if (box.type === "moov") hasMoov = true;
    boxCount++;
    pos = box.end;
  }

  if (boxCount === 0) return buffer;

  if (hasMoov) {
    parseInitTimescale(srcView, srcBytes, 0, srcBytes.byteLength, st);
  }

  if (!hasMoof) {
    return buffer;
  }

  // Copy before modifying so caller-owned buffers remain immutable
  var outBytes = new Uint8Array(srcBytes.byteLength);
  outBytes.set(srcBytes);
  var outView = new DataView(outBytes.buffer, outBytes.byteOffset, outBytes.byteLength);

  pos = 0;
  while (pos < outBytes.byteLength) {
    var topBox = readBoxHeader(outView, outBytes, pos, outBytes.byteLength);
    if (!topBox) return buffer;
    if (topBox.type === "moof") {
      var childPos = topBox.payloadStart;
      while (childPos < topBox.end) {
        var child = readBoxHeader(outView, outBytes, childPos, topBox.end);
        if (!child) return buffer;
        if (child.type === "traf") {
          if (!retimeTraf(outView, outBytes, child.payloadStart, child.end, rate, st)) {
            return buffer;
          }
        }
        childPos = child.end;
      }
    }
    pos = topBox.end;
  }

  return isView ? outBytes : outBytes.buffer;
}

// ---------------------------------------------------------------------------
// 2. Pure-JS ES5 WSOLA Pitch-Preserving Audio Time-Stretcher
// ---------------------------------------------------------------------------

function getHannWindow(frameSize, state) {
  if (state && state._hannWindow && state._hannWindow.length === frameSize) {
    return state._hannWindow;
  }
  var win = new Float32Array(frameSize);
  var twoPiOverN = (2 * Math.PI) / frameSize;
  for (var i = 0; i < frameSize; i++) {
    win[i] = 0.5 * (1 - Math.cos(twoPiOverN * i));
  }
  if (state) state._hannWindow = win;
  return win;
}

/**
 * Waveform Similarity Overlap-Add (WSOLA) time-stretching on mono Float32Array PCM.
 * Output length scales by ~1 / rate while preserving natural voice pitch.
 */
export function wsolaTimeStretch(inputPcm, rate, state) {
  if (!inputPcm || !inputPcm.length) {
    return new Float32Array(0);
  }

  var r = clampRate(rate);
  var inLen = inputPcm.length;

  // Identity fast path
  if (Math.abs(r - 1.0) < 0.0001) {
    var copy = new Float32Array(inLen);
    for (var c = 0; c < inLen; c++) {
      var sample = inputPcm[c];
      copy[c] = isFinite(sample) ? (sample > 1 ? 1 : sample < -1 ? -1 : sample) : 0;
    }
    return copy;
  }

  var outLen = Math.max(1, Math.round(inLen / r));
  var st = state || {};
  var frameSize =
    typeof st.frameSize === "number" && st.frameSize >= 32
      ? Math.floor(st.frameSize)
      : 1024;
  // Ensure even frameSize and smaller than input length
  if (frameSize > inLen) {
    frameSize = inLen - (inLen % 2);
  }

  // Very short buffer fallback: linear interpolation
  if (frameSize < 16) {
    var shortOut = new Float32Array(outLen);
    for (var s = 0; s < outLen; s++) {
      var srcIdx = s * r;
      var i0 = Math.floor(srcIdx);
      var i1 = i0 + 1 < inLen ? i0 + 1 : inLen - 1;
      var frac = srcIdx - i0;
      var v = inputPcm[i0] * (1 - frac) + inputPcm[i1] * frac;
      shortOut[s] = isFinite(v) ? (v > 1 ? 1 : v < -1 ? -1 : v) : 0;
    }
    return shortOut;
  }

  var synthHop = frameSize >> 1;
  var searchRadius =
    typeof st.searchRadius === "number" && st.searchRadius >= 0
      ? Math.floor(st.searchRadius)
      : Math.min(256, frameSize >> 2);
  var hann = getHannWindow(frameSize, st);

  var output = new Float32Array(outLen);
  var norm = new Float32Array(outLen);

  var maxStart = inLen - frameSize;
  var prevBestPos = 0;

  for (var outPos = 0; outPos < outLen; outPos += synthHop) {
    var nominalPos = Math.round(outPos * r);
    if (nominalPos > maxStart) nominalPos = maxStart;
    if (nominalPos < 0) nominalPos = 0;

    var bestPos = nominalPos;

    // Cross-correlation waveform similarity search against natural continuation
    if (outPos > 0 && searchRadius > 0) {
      var refStart = prevBestPos + synthHop;
      if (refStart + synthHop <= inLen) {
        var minCand = nominalPos - searchRadius;
        var maxCand = nominalPos + searchRadius;
        if (minCand < 0) minCand = 0;
        if (maxCand > maxStart) maxCand = maxStart;

        var bestScore = -2;
        var step = searchRadius > 64 ? 2 : 1;

        for (var cand = minCand; cand <= maxCand; cand += step) {
          var dot = 0;
          var eRef = 0;
          var eCand = 0;
          for (var k = 0; k < synthHop; k += 2) {
            var a = inputPcm[refStart + k];
            var b = inputPcm[cand + k];
            dot += a * b;
            eRef += a * a;
            eCand += b * b;
          }
          var denom = Math.sqrt(eRef * eCand) + 1e-9;
          var score = dot / denom;
          if (score > bestScore) {
            bestScore = score;
            bestPos = cand;
          }
        }
      }
    }

    // Overlap-add Hann-windowed frame into output buffer
    var copyLen = outPos + frameSize <= outLen ? frameSize : outLen - outPos;
    for (var n = 0; n < copyLen; n++) {
      var w = hann[n];
      output[outPos + n] += inputPcm[bestPos + n] * w;
      norm[outPos + n] += w;
    }

    prevBestPos = bestPos;
  }

  // Normalize overlap-add weights and clamp to [-1, 1]
  for (var i = 0; i < outLen; i++) {
    var wSum = norm[i];
    var val = wSum > 1e-6 ? output[i] / wSum : output[i];
    if (!isFinite(val)) val = 0;
    else if (val > 1.0) val = 1.0;
    else if (val < -1.0) val = -1.0;
    output[i] = val;
  }

  st.lastRate = r;
  return output;
}

// ---------------------------------------------------------------------------
// 3. Opt-in WebAudio WSOLA Pipeline (graceful fallback if unavailable)
// ---------------------------------------------------------------------------

export function attachWsolaAudioPipeline(video, rate, opts) {
  var o = opts || {};
  var win = o.window !== undefined ? o.window : typeof window !== "undefined" ? window : null;
  var AudioCtx = win && (win.AudioContext || win.webkitAudioContext);
  if (!video || typeof AudioCtx !== "function") {
    return null;
  }
  detachWsolaAudioPipeline();

  try {
    var ctx = new AudioCtx();
    var source = ctx.createMediaElementSource(video);
    var processor =
      typeof ctx.createScriptProcessor === "function" ? ctx.createScriptProcessor(2048, 2, 2) : null;
    if (!processor) {
      source.connect(ctx.destination);
      wsolaPipeline = { ctx: ctx, source: source, processor: null, rate: clampRate(rate) };
      return wsolaPipeline;
    }

    var stateL = { frameSize: 512, searchRadius: 128 };
    var stateR = { frameSize: 512, searchRadius: 128 };
    var pipeline = {
      ctx: ctx,
      source: source,
      processor: processor,
      rate: clampRate(rate),
    };

    processor.onaudioprocess = function (evt) {
      var inBuf = evt.inputBuffer;
      var outBuf = evt.outputBuffer;
      var chCount = Math.min(inBuf.numberOfChannels, outBuf.numberOfChannels);
      var currentRate = pipeline.rate;

      for (var ch = 0; ch < chCount; ch++) {
        var inp = inBuf.getChannelData(ch);
        var outp = outBuf.getChannelData(ch);
        if (Math.abs(currentRate - 1.0) < 0.0001) {
          outp.set(inp);
        } else {
          var stretched = wsolaTimeStretch(inp, currentRate, ch === 0 ? stateL : stateR);
          var len = outp.length;
          var sLen = stretched.length;
          for (var i = 0; i < len; i++) {
            outp[i] = i < sLen ? stretched[i] : 0;
          }
        }
      }
    };

    source.connect(processor);
    processor.connect(ctx.destination);
    wsolaPipeline = pipeline;
    return wsolaPipeline;
  } catch (e) {
    wsolaPipeline = null;
    return null;
  }
}

export function detachWsolaAudioPipeline() {
  if (!wsolaPipeline) return;
  try {
    if (wsolaPipeline.processor) {
      wsolaPipeline.processor.onaudioprocess = null;
      wsolaPipeline.processor.disconnect();
    }
    if (wsolaPipeline.source) wsolaPipeline.source.disconnect();
    if (wsolaPipeline.ctx && typeof wsolaPipeline.ctx.close === "function") {
      wsolaPipeline.ctx.close();
    }
  } catch (e) {}
  wsolaPipeline = null;
}

// ---------------------------------------------------------------------------
// 4. Transition Countdown HUD (Chromium 47-safe CSS, no inset/gap/clamp/backdrop-filter)
// ---------------------------------------------------------------------------

export function formatSpeedHudText(rate, remainingSec) {
  var r = Math.round(clampRate(rate) * 100) / 100;
  var label = r + "x";
  if (typeof remainingSec === "number" && isFinite(remainingSec) && remainingSec >= 0.5) {
    return label + " in " + Math.ceil(remainingSec) + "s...";
  }
  return label;
}

function clearHudTimers() {
  if (typeof hudHideTimer === "function") {
    try { hudHideTimer(); } catch (e) {}
    hudHideTimer = null;
  }
  if (typeof hudTickStop === "function") {
    try { hudTickStop(); } catch (e) {}
    hudTickStop = null;
  }
}

function ensureHudStyle(doc) {
  if (!doc || typeof doc.getElementById !== "function" || typeof doc.createElement !== "function") return;
  if (doc.getElementById(HUD_STYLE_ID)) return;
  var style = doc.createElement("style");
  style.id = HUD_STYLE_ID;
  style.textContent =
    "#" + HUD_ELEMENT_ID + "{" +
    "position:fixed;top:48px;right:48px;z-index:2147483640;" +
    "padding:10px 20px;border-radius:999px;" +
    "background-color:rgba(15,15,15,0.88);color:#ffffff;" +
    "font-family:Roboto,Arial,sans-serif;font-size:22px;font-weight:600;" +
    "letter-spacing:0.3px;border:1px solid rgba(255,255,255,0.2);" +
    "pointer-events:none;opacity:1;transition:opacity 0.2s ease;" +
    "}";
  var head = doc.head || doc.documentElement || doc.body;
  if (head && typeof head.appendChild === "function") {
    head.appendChild(style);
  }
}

export function hideSpeedCountdownHud(docOverride) {
  clearHudTimers();
  var doc = docOverride !== undefined ? docOverride : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.getElementById !== "function") return;
  var el = doc.getElementById(HUD_ELEMENT_ID);
  if (el && el.parentNode && typeof el.parentNode.removeChild === "function") {
    try { el.parentNode.removeChild(el); } catch (e) {}
  }
}

export function updateSpeedCountdownHud(rate, bufferedAheadSec, opts) {
  var o = opts || {};
  var doc = o.document !== undefined ? o.document : typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.createElement !== "function") return null;

  clearHudTimers();
  ensureHudStyle(doc);

  var el = typeof doc.getElementById === "function" ? doc.getElementById(HUD_ELEMENT_ID) : null;
  if (!el) {
    el = doc.createElement("div");
    el.id = HUD_ELEMENT_ID;
    var host = doc.body || doc.documentElement;
    if (host && typeof host.appendChild === "function") {
      host.appendChild(el);
    }
  }

  var remaining =
    typeof bufferedAheadSec === "number" && isFinite(bufferedAheadSec) && bufferedAheadSec > 0
      ? Math.ceil(bufferedAheadSec)
      : 0;

  el.textContent = formatSpeedHudText(rate, remaining);

  if (remaining >= 1 && o.skipTimers !== true) {
    hudTickStop = scheduleInterval(1000, function () {
      remaining--;
      if (remaining > 0) {
        el.textContent = formatSpeedHudText(rate, remaining);
      } else {
        el.textContent = formatSpeedHudText(rate, 0);
        if (typeof hudTickStop === "function") {
          hudTickStop();
          hudTickStop = null;
        }
        hudHideTimer = scheduleTimeout(function () {
          hudHideTimer = null;
          hideSpeedCountdownHud(doc);
        }, 1500);
      }
    });
  } else if (o.skipTimers !== true) {
    hudHideTimer = scheduleTimeout(function () {
      hudHideTimer = null;
      hideSpeedCountdownHud(doc);
    }, 1500);
  }

  return el;
}

// ---------------------------------------------------------------------------
// 5. MSE SourceBuffer.prototype.appendBuffer Hook & Public Speed API
// ---------------------------------------------------------------------------

function getBufferedAheadSeconds(video) {
  if (!video || !video.buffered || typeof video.buffered.length !== "number") return 0;
  var cur = typeof video.currentTime === "number" && isFinite(video.currentTime) ? video.currentTime : 0;
  var maxEnd = cur;
  for (var i = 0; i < video.buffered.length; i++) {
    try {
      var start = video.buffered.start(i);
      var end = video.buffered.end(i);
      if (cur >= start - 0.5 && end > maxEnd) {
        maxEnd = end;
      }
    } catch (e) {}
  }
  return Math.max(0, maxEnd - cur);
}

function installMseHook(opts) {
  if (hookInstalled) return true;
  var o = opts || {};
  var sbCtor =
    o.SourceBuffer !== undefined
      ? o.SourceBuffer
      : typeof SourceBuffer !== "undefined"
        ? SourceBuffer
        : null;
  if (!sbCtor || !sbCtor.prototype || typeof sbCtor.prototype.appendBuffer !== "function") {
    return false;
  }

  patchedSourceBufferProto = sbCtor.prototype;
  origAppendBuffer = patchedSourceBufferProto.appendBuffer;

  patchedSourceBufferProto.appendBuffer = function (data) {
    try {
      var st = this.__axoSpeedState;
      var needRetime = Math.abs(activeRate - 1.0) >= 0.0001 || (st && st.hasRetimed);
      if (needRetime) {
        if (!st) {
          st = createRetimerState();
          this.__axoSpeedState = st;
        }
        var retimed = retimeIsoBmffSegment(data, activeRate, st);
        return origAppendBuffer.call(this, retimed);
      }
    } catch (e) {}
    return origAppendBuffer.call(this, data);
  };

  hookInstalled = true;
  return true;
}

function uninstallMseHook() {
  if (!hookInstalled) return;
  if (patchedSourceBufferProto && typeof origAppendBuffer === "function") {
    try {
      patchedSourceBufferProto.appendBuffer = origAppendBuffer;
    } catch (e) {}
  }
  hookInstalled = false;
  origAppendBuffer = null;
  patchedSourceBufferProto = null;
}

export function getNoReloadSpeed() {
  return activeRate;
}

export function setNoReloadSpeed(rate, opts) {
  var o = opts || {};
  var nextRate = clampRate(rate);
  activeRate = nextRate;

  var video =
    o.video !== undefined
      ? o.video
      : typeof getCurrentVideo === "function"
        ? getCurrentVideo()
        : null;

  // Update WSOLA WebAudio pipeline if active or requested
  if (wsolaPipeline) {
    wsolaPipeline.rate = nextRate;
  } else if (o.enableWsolaAudio && video && Math.abs(nextRate - 1.0) >= 0.0001) {
    attachWsolaAudioPipeline(video, nextRate, o);
  }

  // Graceful fallback to native playbackRate when MSE hook is unavailable
  if (!hookInstalled && video) {
    try {
      video.playbackRate = nextRate;
    } catch (e) {}
  }

  // Show transition countdown HUD when buffered media is ahead of playhead
  var bufferedAhead =
    typeof o.bufferedAheadSec === "number"
      ? o.bufferedAheadSec
      : getBufferedAheadSeconds(video);

  if (o.showHud !== false) {
    updateSpeedCountdownHud(nextRate, bufferedAhead, o);
  }

  return activeRate;
}

export function initWebosNoReloadSpeed(opts) {
  if (initialized) return;
  var o = opts || {};
  if (!isFeatureEnabled(o)) return;

  initialized = true;
  installMseHook(o);

  var readCfg = typeof o.configRead === "function" ? o.configRead : configRead;
  try {
    var savedSpeed = Number(readCfg("videoSpeed"));
    if (isFinite(savedSpeed) && savedSpeed > 0) {
      activeRate = clampRate(savedSpeed);
    }
  } catch (e) {}

  if (typeof onVideoChange === "function") {
    unsubscribers.push(
      onVideoChange(function () {
        hideSpeedCountdownHud(o.document);
      })
    );
  }

  if (
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.addEventListener === "function"
  ) {
    configListener = function (event) {
      var key = event && event.detail && event.detail.key;
      if (key === "enableWebosNoReloadSpeed") {
        if (!isFeatureEnabled(o)) {
          destroyWebosNoReloadSpeed(o);
        }
      } else if (key === "videoSpeed") {
        var val = event && event.detail ? event.detail.value : undefined;
        if (typeof val === "number" && isFinite(val) && val > 0) {
          setNoReloadSpeed(val, { document: o.document });
        }
      }
    };
    configChangeEmitter.addEventListener("configChange", configListener);
  }
}

export function destroyWebosNoReloadSpeed(opts) {
  var o = opts || {};
  uninstallMseHook();
  detachWsolaAudioPipeline();
  hideSpeedCountdownHud(o.document);
  activeRate = 1.0;

  if (!initialized) return;
  initialized = false;

  for (var i = 0; i < unsubscribers.length; i++) {
    try { unsubscribers[i](); } catch (e) {}
  }
  unsubscribers = [];

  if (
    configListener &&
    typeof configChangeEmitter !== "undefined" &&
    configChangeEmitter &&
    typeof configChangeEmitter.removeEventListener === "function"
  ) {
    configChangeEmitter.removeEventListener("configChange", configListener);
    configListener = null;
  }
}

export var destroy = destroyWebosNoReloadSpeed;
