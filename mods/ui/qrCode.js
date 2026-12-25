import qrcode from "qrcode-npm";
import { createBoundedCache } from "../shared/boundedCache.js";

const qrcodes = createBoundedCache(50);

// Returns a data: URL for a QR code of `link`, cached per link. Null on failure.
export function generateQRCode(link) {
  if (qrcodes.has(link)) return qrcodes.get(link);
  const profiles = [
    [6, "M"],
    [8, "M"],
    [10, "M"],
    [10, "L"],
  ];
  let lastErr = null;
  for (let i = 0; i < profiles.length; i++) {
    try {
      const qr = qrcode.qrcode(profiles[i][0], profiles[i][1]);
      qr.addData(link);
      qr.make();
      const qrDataImgTag = qr.createImgTag(8, 8);
      const qrDataUrl = qrDataImgTag.match(/src="([^"]+)"/)?.[1];
      if (qrDataUrl) {
        qrcodes.set(link, qrDataUrl);
        return qrDataUrl;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) {
    console.error("[AxoTube:qrCode] QR code generation failed:", lastErr);
  }
  return null;
}
