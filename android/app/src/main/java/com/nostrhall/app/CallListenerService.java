package com.nostrhall.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * Persistent foreground service that always listens for incoming Nostr calls.
 *
 * Keeps a headless WebView running the lightweight `?callListener=1` web mode
 * (Nostr identity + NIP-04 DM subscription + call invite detection) while the
 * activity is backgrounded or closed. Detected incoming calls are sent to the
 * shared CallAlerts ringtone/full-screen notification with Accept/Decline.
 */
public class CallListenerService extends Service {
    static final String PREFS_NAME = "nostr_hall";
    static final String PREF_ENABLED = "call_listener_enabled";
    private static final String SERVICE_CHANNEL_ID = "nostr_hall_call_listener";
    private static final int SERVICE_NOTIFICATION_ID = 7300;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WebView webView;

    static void start(Context context) {
        Intent intent = new Intent(context, CallListenerService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createServiceChannel();
        startForegroundCompat();
        createListenerWebView();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (webView == null) createListenerWebView();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        CallAlerts.cancelAll(this);
        if (webView != null) {
            webView.removeJavascriptInterface("NostrHallAndroid");
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createServiceChannel() {
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null || manager.getNotificationChannel(SERVICE_CHANNEL_ID) != null) return;
            NotificationChannel channel = new NotificationChannel(
                    SERVICE_CHANNEL_ID, "Call listener", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Keeps Nostr Hall listening for incoming calls in the background");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        } catch (RuntimeException ignored) {
            // ignore
        }
    }

    private void startForegroundCompat() {
        Intent open = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(
                this, 4310, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification;
        try {
            notification = new Notification.Builder(this, SERVICE_CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_call_notification)
                    .setContentTitle("Nostr Hall")
                    .setContentText("Listening for incoming calls")
                    .setColor(Color.parseColor("#22D3EE"))
                    .setCategory(Notification.CATEGORY_SERVICE)
                    .setOngoing(true)
                    .setContentIntent(pending)
                    .build();
        } catch (RuntimeException e) {
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(SERVICE_NOTIFICATION_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(SERVICE_NOTIFICATION_ID, notification);
            }
        } catch (RuntimeException ignored) {
            // Foreground restrictions were temporarily active; START_STICKY will retry.
        }
    }

    @SuppressWarnings("deprecation")
    private void createListenerWebView() {
        try {
            webView = new WebView(this);
            WebSettings s = webView.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setDatabaseEnabled(true);
            s.setGeolocationEnabled(false);
            s.setMediaPlaybackRequiresUserGesture(false);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            s.setSupportZoom(false);
            s.setBuiltInZoomControls(false);
            s.setDisplayZoomControls(false);
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            s.setCacheMode(WebSettings.LOAD_DEFAULT);
            s.setTextZoom(100);
            s.setSupportMultipleWindows(false);
            String ua = s.getUserAgentString();
            if (ua != null && !ua.contains("NostrHallAndroid")) {
                s.setUserAgentString(ua + " NostrHallAndroid/1.0");
            }
            webView.setBackgroundColor(Color.parseColor("#060A13"));
            webView.setVisibility(View.GONE);
            webView.addJavascriptInterface(new ListenerBridge(), "NostrHallAndroid");
            webView.setWebViewClient(new ListenerClient());
            webView.setWebChromeClient(new WebChromeClient());
            webView.loadUrl(WebAssets.START_URL + "?callListener=1");
        } catch (RuntimeException e) {
            webView = null;
        }
    }

    private final class ListenerClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!WebAssets.isAppHost(uri)) return null;
            return WebAssets.serve(CallListenerService.this, uri.getPath());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return request.getUrl() == null || !WebAssets.isAppHost(request.getUrl());
        }
    }

    private final class ListenerBridge {
        @JavascriptInterface
        public void showIncomingCall(String callId, String callerName, String media) {
            final String id = callId == null ? "" : callId;
            final String name = callerName == null ? "Nostr contact" : callerName;
            final String mediaWord = "audio".equals(media) ? "audio" : "video";
            mainHandler.post(() -> CallAlerts.show(CallListenerService.this, id, name, mediaWord));
        }

        @JavascriptInterface
        public void cancelIncomingCall(String callId) {
            final String id = callId == null ? "" : callId;
            mainHandler.post(() -> CallAlerts.cancel(CallListenerService.this, id));
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject info = new JSONObject();
                info.put("platform", "android");
                info.put("callListener", true);
                info.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                info.put("sdkInt", Build.VERSION.SDK_INT);
                String version = "0.0.0";
                try {
                    version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                } catch (Exception ignored) {
                    // keep fallback
                }
                info.put("appVersion", version);
                return info.toString();
            } catch (Exception e) {
                return "{\"platform\":\"android\",\"callListener\":true}";
            }
        }

        @JavascriptInterface
        public boolean beginDownload(String filename, String mime) {
            return false;
        }

        @JavascriptInterface
        public boolean appendDownloadChunk(String base64) {
            return false;
        }

        @JavascriptInterface
        public String finishDownload() {
            return "{\"ok\":false,\"error\":\"background listener\"}";
        }

        @JavascriptInterface
        public void abortDownload() {
            // no-op in background listener
        }
    }
}
