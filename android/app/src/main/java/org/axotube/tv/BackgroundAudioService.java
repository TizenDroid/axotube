package org.axotube.tv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * Lightweight foreground service keeping WebView audio alive in the background on Android TV.
 * Creates a low-importance notification channel (API 26+), acquires AUDIOFOCUS_GAIN, and
 * listens for AudioManager.ACTION_AUDIO_BECOMING_NOISY to pause playback immediately when
 * Bluetooth headphones or audio outputs disconnect.
 * MinSdk 23 safe.
 */
public final class BackgroundAudioService extends Service {
    private static final String TAG = "AxoTubeBgAudio";
    public static final String CHANNEL_ID = "axotube_bg_audio";
    public static final int NOTIFICATION_ID = 1001;
    public static final String EXTRA_TITLE = "title";
    public static final String ACTION_AUDIO_BECOMING_NOISY_PAUSE =
            "org.axotube.tv.ACTION_AUDIO_BECOMING_NOISY_PAUSE";

    public interface NoisyListener {
        void onAudioBecomingNoisy();
    }

    private static volatile NoisyListener noisyListener;

    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;
    private boolean hasAudioFocus;
    private boolean noisyReceiverRegistered;

    private final AudioManager.OnAudioFocusChangeListener focusChangeListener =
            new AudioManager.OnAudioFocusChangeListener() {
                @Override
                public void onAudioFocusChange(int focusChange) {
                    if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                            || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                        notifyPlaybackPause();
                    }
                }
            };

    private final BroadcastReceiver noisyReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent != null
                    && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                Log.i(TAG, "Audio becoming noisy; pausing playback");
                notifyPlaybackPause();
                stopSelf();
            }
        }
    };

    public static void setNoisyListener(NoisyListener listener) {
        noisyListener = listener;
    }

    private void notifyPlaybackPause() {
        NoisyListener listener = noisyListener;
        if (listener != null) {
            try {
                listener.onAudioBecomingNoisy();
            } catch (Exception e) {
                Log.w(TAG, "Noisy listener callback failed", e);
            }
        }
        try {
            Intent broadcast = new Intent(ACTION_AUDIO_BECOMING_NOISY_PAUSE);
            broadcast.setPackage(getPackageName());
            sendBroadcast(broadcast);
        } catch (Exception e) {
            Log.w(TAG, "Noisy pause broadcast failed", e);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        audioManager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        createNotificationChannel();
        registerNoisyReceiver();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent != null ? intent.getStringExtra(EXTRA_TITLE) : null;
        requestAudioFocus();
        Notification notification = buildNotification(title);
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception e) {
            Log.w(TAG, "startForeground failed", e);
        }
        return START_NOT_STICKY;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "AxoTube Background Audio",
                    NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Keeps audio playing when AxoTube is in the background");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        } catch (Exception e) {
            Log.w(TAG, "Failed to create notification channel", e);
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification(String title) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        String contentText = (title != null && !title.trim().isEmpty())
                ? title.trim()
                : "Return to AxoTube";

        int iconRes = getApplicationInfo() != null && getApplicationInfo().icon != 0
                ? getApplicationInfo().icon
                : android.R.drawable.ic_media_play;

        builder.setContentTitle("AxoTube playing in background")
                .setContentText(contentText)
                .setSmallIcon(iconRes)
                .setContentIntent(contentIntent)
                .setOngoing(true);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            builder.setPriority(Notification.PRIORITY_LOW);
        }

        return builder.build();
    }

    @SuppressWarnings("deprecation")
    private void requestAudioFocus() {
        if (audioManager == null || hasAudioFocus) return;
        try {
            int result;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .build();
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(attrs)
                        .setOnAudioFocusChangeListener(focusChangeListener)
                        .build();
                result = audioManager.requestAudioFocus(focusRequest);
            } else {
                result = audioManager.requestAudioFocus(
                        focusChangeListener,
                        AudioManager.STREAM_MUSIC,
                        AudioManager.AUDIOFOCUS_GAIN);
            }
            hasAudioFocus = (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
        } catch (Exception e) {
            Log.w(TAG, "requestAudioFocus failed", e);
        }
    }

    @SuppressWarnings("deprecation")
    private void abandonAudioFocus() {
        if (audioManager == null || !hasAudioFocus) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
            } else {
                audioManager.abandonAudioFocus(focusChangeListener);
            }
        } catch (Exception e) {
            Log.w(TAG, "abandonAudioFocus failed", e);
        } finally {
            hasAudioFocus = false;
            focusRequest = null;
        }
    }

    private void registerNoisyReceiver() {
        if (noisyReceiverRegistered) return;
        try {
            IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            registerReceiver(noisyReceiver, filter);
            noisyReceiverRegistered = true;
        } catch (Exception e) {
            Log.w(TAG, "Failed to register ACTION_AUDIO_BECOMING_NOISY receiver", e);
        }
    }

    private void unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return;
        noisyReceiverRegistered = false;
        try {
            unregisterReceiver(noisyReceiver);
        } catch (Exception ignored) { }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onDestroy() {
        unregisterNoisyReceiver();
        abandonAudioFocus();
        try {
            stopForeground(true);
        } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
