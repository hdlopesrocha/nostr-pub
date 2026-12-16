package com.nostrhall.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Shared incoming-call alert state used by both MainActivity and the
 * background CallListenerService (same process). Guarantees one notification,
 * ringtone and vibration loop per call even when both WebViews see the invite.
 */
final class CallAlerts {
    static final String CHANNEL_ID = "nostr_hall_calls";
    static final int NOTIFICATION_ID = 7301;
    static final String ACTION_CALL_ACCEPT = "com.nostrhall.app.action.CALL_ACCEPT";
    static final String ACTION_CALL_DECLINE = "com.nostrhall.app.action.CALL_DECLINE";
    static final String ACTION_INCOMING_CALL = "com.nostrhall.app.action.INCOMING_CALL";
    static final String EXTRA_CALL_ID = "call_id";
    private static final int REQ_CALL_OPEN = 4301;
    private static final int REQ_CALL_ACCEPT = 4302;
    private static final int REQ_CALL_DECLINE = 4303;
    private static final long CALL_RING_TIMEOUT_MS = 45_000L;

    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static Ringtone ringtone;
    private static MediaPlayer ringPlayer;
    private static Vibrator vibrator;
    private static String activeCallId = "";
    private static String activeCaller = "";
    private static String activeMedia = "video";
    private static boolean alertActive = false;
    private static Runnable timeoutRunnable;

    private CallAlerts() {}

    static synchronized void ensureChannel(Context context) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("Incoming Nostr Hall calls with Accept and Decline actions");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            channel.setShowBadge(true);
            manager.createNotificationChannel(channel);
        } catch (RuntimeException ignored) {
            // best effort
        }
    }

    static synchronized boolean hasActiveCall() {
        return alertActive && !activeCallId.isEmpty();
    }

    static synchronized void show(Context context, String callId, String callerName, String media) {
        Context app = context.getApplicationContext();
        ensureChannel(app);
        String id = callId == null ? "" : callId;
        if (alertActive && !id.isEmpty() && id.equals(activeCallId)) {
            postNotification(app);
            return;
        }
        stopRingingInternal();
        cancelNotificationInternal(app);
        activeCallId = id;
        activeCaller = sanitizeCallerName(callerName);
        activeMedia = "audio".equals(media) ? "audio" : "video";
        alertActive = true;
        startRinging(app);
        scheduleTimeout(app, activeCallId);
        postNotification(app);
    }

    static synchronized void cancel(Context context, String callId) {
        Context app = context.getApplicationContext();
        if (callId == null || callId.isEmpty() || activeCallId.isEmpty() || callId.equals(activeCallId)) {
            cancelAll(context);
        }
    }

    static synchronized void cancelAll(Context context) {
        Context app = context.getApplicationContext();
        alertActive = false;
        activeCallId = "";
        activeCaller = "";
        if (timeoutRunnable != null) {
            handler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
        stopRingingInternal();
        cancelNotificationInternal(app);
    }

    /** Called after POST_NOTIFICATIONS is granted to reveal an alert that was already ringing. */
    static synchronized void refreshNotification(Context context) {
        if (!alertActive || activeCallId.isEmpty()) return;
        Context app = context.getApplicationContext();
        ensureChannel(app);
        postNotification(app);
    }

    private static void scheduleTimeout(Context app, String callId) {
        if (timeoutRunnable != null) handler.removeCallbacks(timeoutRunnable);
        timeoutRunnable = () -> {
            synchronized (CallAlerts.class) {
                if (alertActive && callId.equals(activeCallId)) {
                    alertActive = false;
                    activeCallId = "";
                    activeCaller = "";
                    timeoutRunnable = null;
                    stopRingingInternal();
                    cancelNotificationInternal(app);
                }
            }
        };
        handler.postDelayed(timeoutRunnable, CALL_RING_TIMEOUT_MS);
    }

    private static void postNotification(Context app) {
        if (!alertActive || activeCallId.isEmpty()) return;
        if (Build.VERSION.SDK_INT >= 33
                && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager manager = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        int immutableUpdate = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent fullIntent = new Intent(app, MainActivity.class)
                .setAction(ACTION_INCOMING_CALL)
                .putExtra(EXTRA_CALL_ID, activeCallId)
                .putExtra("caller", activeCaller)
                .putExtra("media", activeMedia)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent fullPending = PendingIntent.getActivity(app, REQ_CALL_OPEN, fullIntent, immutableUpdate);
        Intent acceptIntent = new Intent(app, MainActivity.class)
                .setAction(ACTION_CALL_ACCEPT)
                .putExtra(EXTRA_CALL_ID, activeCallId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent acceptPending = PendingIntent.getActivity(app, REQ_CALL_ACCEPT, acceptIntent, immutableUpdate);
        Intent declineIntent = new Intent(app, MainActivity.class)
                .setAction(ACTION_CALL_DECLINE)
                .putExtra(EXTRA_CALL_ID, activeCallId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent declinePending = PendingIntent.getActivity(app, REQ_CALL_DECLINE, declineIntent, immutableUpdate);

        Notification.Action declineAction = new Notification.Action.Builder(
                Icon.createWithResource(app, R.drawable.ic_call_decline), "Decline", declinePending).build();
        Notification.Action acceptAction = new Notification.Action.Builder(
                Icon.createWithResource(app, R.drawable.ic_call_accept), "Accept", acceptPending).build();
        Notification notification;
        try {
            notification = new Notification.Builder(app, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_call_notification)
                    .setContentTitle("Incoming " + activeMedia + " call")
                    .setContentText(activeCaller + " is calling on Nostr Hall")
                    .setCategory(Notification.CATEGORY_CALL)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setPriority(Notification.PRIORITY_MAX)
                    .setOngoing(true)
                    .setAutoCancel(false)
                    .setOnlyAlertOnce(true)
                    .setColor(Color.parseColor("#22D3EE"))
                    .setContentIntent(fullPending)
                    .setFullScreenIntent(fullPending, true)
                    .addAction(declineAction)
                    .addAction(acceptAction)
                    .build();
        } catch (RuntimeException e) {
            return;
        }
        try {
            manager.notify(NOTIFICATION_ID, notification);
        } catch (SecurityException ignored) {
            // permission revoked between check and notify
        }
    }

    private static void cancelNotificationInternal(Context app) {
        try {
            NotificationManager manager = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.cancel(NOTIFICATION_ID);
        } catch (RuntimeException ignored) {
            // ignore
        }
    }

    private static int ringUsage(Context app) {
        int usage = AudioAttributes.USAGE_NOTIFICATION_RINGTONE;
        try {
            AudioManager audio = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
            if (audio != null) {
                boolean normalRinger = audio.getRingerMode() == AudioManager.RINGER_MODE_NORMAL
                        && audio.getStreamVolume(AudioManager.STREAM_RING) > 0;
                if (!normalRinger) {
                    // Phone is on vibrate/silent or ring volume is zero: still ring audibly via alarm/media.
                    if (audio.getStreamVolume(AudioManager.STREAM_ALARM) > 0) {
                        usage = AudioAttributes.USAGE_ALARM;
                    } else {
                        usage = AudioAttributes.USAGE_MEDIA;
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // fall back to ringtone stream
        }
        return usage;
    }

    private static int streamTypeForUsage(int usage) {
        if (usage == AudioAttributes.USAGE_ALARM) return AudioManager.STREAM_ALARM;
        if (usage == AudioAttributes.USAGE_MEDIA) return AudioManager.STREAM_MUSIC;
        return AudioManager.STREAM_RING;
    }

    private static void startRinging(Context app) {
        stopRingingInternal();
        int usage = ringUsage(app);
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(usage)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        boolean started = false;
        // Primary: bundled looping ringtone WAV (guaranteed audible even if the system ringtone is unset).
        try {
            MediaPlayer player = MediaPlayer.create(app, R.raw.call_ring, attrs, 0);
            if (player != null) {
                player.setLooping(true);
                player.start();
                ringPlayer = player;
                started = true;
            }
        } catch (RuntimeException ignored) {
            // fall through to system ringtone
        }
        if (!started) {
            // Fallback: the device's default ringtone, looping where supported.
            try {
                Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                if (uri != null) {
                    ringtone = RingtoneManager.getRingtone(app, uri);
                    if (ringtone != null) {
                        if (Build.VERSION.SDK_INT >= 28) {
                            ringtone.setAudioAttributes(attrs);
                            ringtone.setLooping(true);
                        } else {
                            ringtone.setStreamType(streamTypeForUsage(usage));
                        }
                        ringtone.play();
                    }
                }
            } catch (RuntimeException ignored) {
                // no ringtone available
            }
        }
        try {
            vibrator = (Vibrator) app.getSystemService(Context.VIBRATOR_SERVICE);
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = {0, 800, 600};
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            }
        } catch (RuntimeException ignored) {
            // vibration unavailable
        }
    }

    private static void stopRingingInternal() {
        if (ringPlayer != null) {
            try {
                if (ringPlayer.isPlaying()) ringPlayer.stop();
            } catch (RuntimeException ignored) {
                // ignore
            }
            try {
                ringPlayer.release();
            } catch (RuntimeException ignored) {
                // ignore
            }
            ringPlayer = null;
        }
        if (ringtone != null) {
            try {
                if (ringtone.isPlaying()) ringtone.stop();
            } catch (RuntimeException ignored) {
                // ignore
            }
            ringtone = null;
        }
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (RuntimeException ignored) {
                // ignore
            }
            vibrator = null;
        }
    }

    private static String sanitizeCallerName(String raw) {
        if (raw == null) return "Nostr contact";
        String cleaned = raw.replaceAll("[\\u0000-\\u001f\\u007f]", "")
                .replaceAll("\\s+", " ")
                .trim();
        if (cleaned.isEmpty()) cleaned = "Nostr contact";
        return cleaned.length() > 48 ? cleaned.substring(0, 48) : cleaned;
    }
}
