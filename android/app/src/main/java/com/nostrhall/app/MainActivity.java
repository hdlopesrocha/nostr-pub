package com.nostrhall.app;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaScannerConnection;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Nostr Hall — full Android app.
 *
 * The complete web app (P2P WebRTC rooms, calls, stores, product catalog, OSM maps,
 * Messenger with live location, self-custodial escrow) is bundled in assets/www and
 * served from a secure local origin (https://appassets.androidplatform.net/nostr-webrtc/).
 * Native code adds:
 *   • runtime geolocation permission bridge for navigator.geolocation.watchPosition
 *   • camera + microphone permission grants for WebRTC getUserMedia / calls
 *   • Android document picker for store product images & host file uploads
 *   • native chunked download bridge (window.NostrHallAndroid) + DownloadManager fallback
 *   • external link handling, hardware Back navigation, dark system bars, branded splash
 *   • incoming-call ringing: high-priority heads-up/full-screen notification with Accept/Decline
 *     actions, looping ringtone + vibration, lock-screen wake, action delivery back to the web call UI
 */
public class MainActivity extends Activity {

    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String BASE_PATH = "/nostr-webrtc/";
    private static final String START_URL = "https://" + APP_HOST + BASE_PATH + "index.html";
    private static final int REQ_LOCATION = 4201;
    private static final int REQ_MEDIA = 4202;
    private static final int REQ_FILE_CHOOSER = 4203;
    private static final int REQ_NOTIFICATIONS = 4204;
    private static final int REQ_CALL_OPEN = 4301;
    private static final int REQ_CALL_ACCEPT = 4302;
    private static final int REQ_CALL_DECLINE = 4303;
    private static final String CALL_CHANNEL_ID = "nostr_hall_calls";
    private static final int CALL_NOTIFICATION_ID = 7301;
    private static final String ACTION_CALL_ACCEPT = "com.nostrhall.app.action.CALL_ACCEPT";
    private static final String ACTION_CALL_DECLINE = "com.nostrhall.app.action.CALL_DECLINE";
    private static final String ACTION_INCOMING_CALL = "com.nostrhall.app.action.INCOMING_CALL";

    private FrameLayout root;
    private WebView webView;
    private View loadingView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean pageReady = false;

    private GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;
    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> pendingFileCallback;

    private final Object downloadLock = new Object();
    private OutputStream downloadStream;
    private Uri downloadMediaUri;
    private File downloadFile;
    private String downloadName = "";
    private boolean downloadActive = false;

    private Ringtone callRingtone;
    private Vibrator callVibrator;
    private String incomingCallId = "";
    private String incomingCaller = "";
    private String incomingMedia = "video";
    private String pendingCallAction = "";
    private String pendingCallActionId = "";
    private int callActionAttempts = 0;

    // ---------------------------------------------------------------------
    // Lifecycle
    // ---------------------------------------------------------------------

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        createCallNotificationChannel();
        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#060A13"));
        window.setNavigationBarColor(Color.parseColor("#060A13"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
            window.setStatusBarContrastEnforced(false);
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#060A13"));
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        webView = new WebView(this);
        configureWebView();
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        loadingView = buildLoadingView();
        root.addView(loadingView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);

        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debuggable) WebView.setWebContentsDebuggingEnabled(true);

        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            try {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            } catch (RuntimeException ignored) {
                // ignore
            }
        }

        webView.loadUrl(START_URL);
        handleCallIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallIntent(intent);
    }

    @Override
    protected void onDestroy() {
        cancelCallAlert();
        abortNativeDownload();
        if (pendingPermissionRequest != null) {
            try {
                pendingPermissionRequest.deny();
            } catch (RuntimeException ignored) {
                // WebView may already be gone.
            }
            pendingPermissionRequest = null;
        }
        if (pendingFileCallback != null) {
            try {
                pendingFileCallback.onReceiveValue(null);
            } catch (RuntimeException ignored) {
                // ignore
            }
            pendingFileCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("NostrHallAndroid");
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        mainHandler.postDelayed(() -> {
            if (webView != null) {
                webView.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null);
            }
        }, 160);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    // ---------------------------------------------------------------------
    // WebView setup + loading screen
    // ---------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("NostrHallAndroid")) {
            s.setUserAgentString(ua + " NostrHallAndroid/1.0");
        }

        webView.setBackgroundColor(Color.parseColor("#060A13"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setWebViewClient(new LocalAssetClient());
        webView.setWebChromeClient(new HallChromeClient());
        webView.addJavascriptInterface(new Bridge(), "NostrHallAndroid");
        webView.setDownloadListener(new HallDownloadListener());
    }

    private View buildLoadingView() {
        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(Color.parseColor("#060A13"));

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        TextView mark = new TextView(this);
        mark.setText("N");
        mark.setTextColor(Color.parseColor("#07101F"));
        mark.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        mark.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        mark.setGravity(Gravity.CENTER);
        mark.setBackgroundColor(Color.TRANSPARENT);
        box.addView(mark);

        TextView title = new TextView(this);
        title.setText("Nostr Hall");
        title.setTextColor(Color.parseColor("#F1EFFF"));
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLp.topMargin = dp(8);
        box.addView(title, titleLp);

        TextView sub = new TextView(this);
        sub.setText("P2P  ·  STORES  ·  MESSENGER");
        sub.setTextColor(Color.parseColor("#22D3EE"));
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        sub.setLetterSpacing(0.18f);
        sub.setTypeface(Typeface.MONOSPACE);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(8);
        box.addView(sub, subLp);

        ProgressBar progress = new ProgressBar(this);
        LinearLayout.LayoutParams progLp = new LinearLayout.LayoutParams(dp(28), dp(28));
        progLp.topMargin = dp(24);
        box.addView(progress, progLp);

        overlay.addView(box, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        return overlay;
    }

    private void hideLoading() {
        if (loadingView == null) return;
        final View v = loadingView;
        loadingView = null;
        v.animate()
                .alpha(0f)
                .setDuration(280)
                .withEndAction(() -> {
                    if (root != null) root.removeView(v);
                })
                .start();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    // ---------------------------------------------------------------------
    // Permissions (geolocation, camera + microphone for WebRTC)
    // ---------------------------------------------------------------------

    private boolean hasPermission(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocationPermission() {
        return hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                || hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION);
    }

    private static boolean isTrustedOrigin(Uri origin) {
        return origin != null && "https".equals(origin.getScheme()) && APP_HOST.equals(origin.getHost());
    }

    private static List<String> mediaResources(PermissionRequest request) {
        List<String> out = new ArrayList<>();
        String[] resources = request.getResources();
        if (resources == null) return out;
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)
                    || PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                out.add(resource);
            }
        }
        return out;
    }

    private List<String> missingMediaPermissionsFor(PermissionRequest request) {
        List<String> missing = new ArrayList<>();
        String[] resources = request.getResources();
        if (resources == null) return missing;
        for (String resource : resources) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                if (!hasPermission(Manifest.permission.CAMERA) && !missing.contains(Manifest.permission.CAMERA)) {
                    missing.add(Manifest.permission.CAMERA);
                }
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                if (!hasPermission(Manifest.permission.RECORD_AUDIO) && !missing.contains(Manifest.permission.RECORD_AUDIO)) {
                    missing.add(Manifest.permission.RECORD_AUDIO);
                }
            }
        }
        return missing;
    }

    private void grantMediaResources(PermissionRequest request) {
        List<String> allowed = mediaResources(request);
        if (allowed.isEmpty()) {
            request.deny();
            return;
        }
        try {
            request.grant(allowed.toArray(new String[0]));
        } catch (RuntimeException ignored) {
            // WebView may have cancelled the request while the permission dialog was open.
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATIONS) {
            if (!incomingCallId.isEmpty() && hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
                showIncomingCallNotification(incomingCallId, incomingCaller, incomingMedia);
            }
            return;
        }
        if (requestCode == REQ_LOCATION) {
            GeolocationPermissions.Callback callback = pendingGeoCallback;
            String origin = pendingGeoOrigin;
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
            if (callback != null) callback.invoke(origin, hasLocationPermission(), false);
            return;
        }
        if (requestCode == REQ_MEDIA) {
            PermissionRequest request = pendingPermissionRequest;
            pendingPermissionRequest = null;
            if (request == null) return;
            if (missingMediaPermissionsFor(request).isEmpty()) grantMediaResources(request);
            else request.deny();
        }
    }

    private final class HallChromeClient extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            Uri uri = origin != null ? Uri.parse(origin) : null;
            if (uri == null || !APP_HOST.equals(uri.getHost())) {
                callback.invoke(origin, false, false);
                return;
            }
            if (hasLocationPermission()) {
                callback.invoke(origin, true, false);
                return;
            }
            if (pendingGeoCallback != null) {
                try {
                    pendingGeoCallback.invoke(pendingGeoOrigin, false, false);
                } catch (RuntimeException ignored) {
                    // replaced by newer prompt
                }
            }
            pendingGeoCallback = callback;
            pendingGeoOrigin = origin;
            requestPermissions(new String[]{
                    Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION
            }, REQ_LOCATION);
        }

        @Override
        public void onGeolocationPermissionsHidePrompt() {
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (!isTrustedOrigin(request.getOrigin()) || mediaResources(request).isEmpty()) {
                request.deny();
                return;
            }
            List<String> missing = missingMediaPermissionsFor(request);
            if (missing.isEmpty()) {
                grantMediaResources(request);
                return;
            }
            if (pendingPermissionRequest != null) {
                try {
                    pendingPermissionRequest.deny();
                } catch (RuntimeException ignored) {
                    // replaced by newer request
                }
            }
            pendingPermissionRequest = request;
            requestPermissions(missing.toArray(new String[0]), REQ_MEDIA);
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingPermissionRequest == request) pendingPermissionRequest = null;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                         FileChooserParams fileChooserParams) {
            if (pendingFileCallback != null) {
                try {
                    pendingFileCallback.onReceiveValue(null);
                } catch (RuntimeException ignored) {
                    // ignore
                }
                pendingFileCallback = null;
            }
            pendingFileCallback = filePathCallback;

            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            String mime = "*/*";
            if (fileChooserParams != null) {
                String[] accept = fileChooserParams.getAcceptTypes();
                if (accept != null) {
                    for (String type : accept) {
                        if (type != null && !type.trim().isEmpty()) {
                            String clean = type.trim();
                            if (!clean.startsWith(".") && !clean.contains(",")) {
                                mime = clean;
                                break;
                            }
                        }
                    }
                }
                if (fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
            }
            intent.setType(mime);
            try {
                startActivityForResult(Intent.createChooser(intent, "Choose file"), REQ_FILE_CHOOSER);
                return true;
            } catch (RuntimeException err) {
                pendingFileCallback = null;
                try {
                    filePathCallback.onReceiveValue(null);
                } catch (RuntimeException ignored) {
                    // ignore
                }
                return false;
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> callback = pendingFileCallback;
            pendingFileCallback = null;
            if (callback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    List<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount() && uris.size() < 32; i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                    if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            callback.onReceiveValue(results);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ---------------------------------------------------------------------
    // Asset hosting + navigation
    // ---------------------------------------------------------------------

    private final class LocalAssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !"https".equals(uri.getScheme()) || !APP_HOST.equals(uri.getHost())) return null;
            return serveAsset(uri.getPath());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return handleNavigation(request.getUrl());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            return handleNavigation(Uri.parse(url));
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
            hideLoading();
            deliverPendingCallAction();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame() && !pageReady) hideLoading();
        }
    }

    private boolean handleNavigation(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if (scheme == null) return false;
        if ("https".equals(scheme) && APP_HOST.equals(uri.getHost())) {
            String path = uri.getPath();
            if (path != null && path.toLowerCase(Locale.ROOT).endsWith(".apk")) {
                Toast.makeText(this, "You are already using the Nostr Hall Android app", Toast.LENGTH_SHORT).show();
                return true;
            }
            return false;
        }
        if ("about".equals(scheme) || "data".equals(scheme) || "blob".equals(scheme) || "javascript".equals(scheme)) {
            return false;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (RuntimeException ignored) {
            // No handler installed — keep the current screen.
        }
        return true;
    }

    private WebResourceResponse serveAsset(String rawPath) {
        String path = rawPath == null ? "/" : rawPath;
        if (path.equals("/nostr-webrtc") || path.equals(BASE_PATH) || path.isEmpty() || path.equals("/")) {
            path = "/index.html";
        } else if (path.startsWith(BASE_PATH)) {
            path = "/" + path.substring(BASE_PATH.length());
        }
        if (path.isEmpty()) path = "/index.html";
        String lower = path.toLowerCase(Locale.ROOT);
        if (path.contains("..") || lower.endsWith(".apk")) {
            return simpleResponse(404, "Not Found", "text/plain",
                    "Not found".getBytes(StandardCharsets.UTF_8));
        }
        String assetPath = "www" + (path.startsWith("/") ? path : "/" + path);
        try {
            InputStream stream = getAssets().open(assetPath);
            String mime = guessMime(assetPath);
            String encoding = isTextMime(mime) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException e) {
            if (!path.contains(".")) {
                try {
                    InputStream stream = getAssets().open("www/index.html");
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-cache");
                    return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers, stream);
                } catch (IOException ignored) {
                    // fall through to 404
                }
            }
            return simpleResponse(404, "Not Found", "text/plain",
                    "Not found".getBytes(StandardCharsets.UTF_8));
        }
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/") || mime.equals("application/javascript")
                || mime.equals("application/json") || mime.equals("image/svg+xml")
                || mime.equals("application/manifest+json");
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json") || lower.endsWith(".map")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".xml")) return "application/xml";
        return "application/octet-stream";
    }

    private static WebResourceResponse simpleResponse(int status, String reason, String mime, byte[] body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(mime, "utf-8", status, reason, headers, new ByteArrayInputStream(body));
    }

    // ---------------------------------------------------------------------
    // Incoming call notifications, ringing + Accept/Decline actions
    // ---------------------------------------------------------------------

    private static String sanitizeCallerName(String raw) {
        if (raw == null) return "Nostr contact";
        String cleaned = raw.replaceAll("[\\u0000-\\u001f\\u007f]", "")
                .replaceAll("\\s+", " ")
                .trim();
        if (cleaned.isEmpty()) cleaned = "Nostr contact";
        return cleaned.length() > 48 ? cleaned.substring(0, 48) : cleaned;
    }

    private static String escapeJs(String value) {
        if (value == null) return "";
        return value.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "\\n")
                .replace("\r", "\\r");
    }

    private static boolean isJsTrue(String value) {
        return "true".equals(value) || "\"true\"".equals(value);
    }

    private void createCallNotificationChannel() {
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager == null) return;
            if (manager.getNotificationChannel(CALL_CHANNEL_ID) != null) return;
            NotificationChannel channel = new NotificationChannel(
                    CALL_CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription("Incoming Nostr Hall calls with Accept and Decline actions");
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            channel.setShowBadge(true);
            manager.createNotificationChannel(channel);
        } catch (RuntimeException ignored) {
            // channel setup is best-effort
        }
    }

    private void showIncomingCallNotification(String callId, String callerName, String media) {
        incomingCallId = callId == null ? "" : callId;
        incomingCaller = sanitizeCallerName(callerName);
        incomingMedia = "audio".equals(media) ? "audio" : "video";
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            startCallRinging();
            try {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            } catch (RuntimeException ignored) {
                // ignore
            }
            return;
        }
        createCallNotificationChannel();
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            startCallRinging();
            return;
        }
        int immutableUpdate = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent fullIntent = new Intent(this, MainActivity.class)
                .setAction(ACTION_INCOMING_CALL)
                .putExtra("call_id", incomingCallId)
                .putExtra("caller", incomingCaller)
                .putExtra("media", incomingMedia)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent fullPending = PendingIntent.getActivity(this, REQ_CALL_OPEN, fullIntent, immutableUpdate);
        Intent acceptIntent = new Intent(this, MainActivity.class)
                .setAction(ACTION_CALL_ACCEPT)
                .putExtra("call_id", incomingCallId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent acceptPending = PendingIntent.getActivity(this, REQ_CALL_ACCEPT, acceptIntent, immutableUpdate);
        Intent declineIntent = new Intent(this, MainActivity.class)
                .setAction(ACTION_CALL_DECLINE)
                .putExtra("call_id", incomingCallId)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent declinePending = PendingIntent.getActivity(this, REQ_CALL_DECLINE, declineIntent, immutableUpdate);

        Notification.Action declineAction = new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_call_decline), "Decline", declinePending).build();
        Notification.Action acceptAction = new Notification.Action.Builder(
                Icon.createWithResource(this, R.drawable.ic_call_accept), "Accept", acceptPending).build();
        Notification notification;
        try {
            notification = new Notification.Builder(this, CALL_CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_call_notification)
                    .setContentTitle("Incoming " + incomingMedia + " call")
                    .setContentText(incomingCaller + " is calling on Nostr Hall")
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
            startCallRinging();
            return;
        }
        try {
            manager.notify(CALL_NOTIFICATION_ID, notification);
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS may have been denied between checks
        }
        startCallRinging();
    }

    private void startCallRinging() {
        stopCallRinging();
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri != null) {
                callRingtone = RingtoneManager.getRingtone(getApplicationContext(), uri);
                if (callRingtone != null) {
                    if (Build.VERSION.SDK_INT >= 28) {
                        AudioAttributes attrs = new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build();
                        callRingtone.setAudioAttributes(attrs);
                        callRingtone.setLooping(true);
                    } else {
                        callRingtone.setStreamType(AudioManager.STREAM_RING);
                    }
                    callRingtone.play();
                }
            }
        } catch (RuntimeException ignored) {
            // no ringtone available
        }
        try {
            callVibrator = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (callVibrator != null && callVibrator.hasVibrator()) {
                long[] pattern = {0, 800, 600};
                callVibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
            }
        } catch (RuntimeException ignored) {
            // vibration unavailable
        }
    }

    private void stopCallRinging() {
        if (callRingtone != null) {
            try {
                if (callRingtone.isPlaying()) callRingtone.stop();
            } catch (RuntimeException ignored) {
                // ignore
            }
            callRingtone = null;
        }
        if (callVibrator != null) {
            try {
                callVibrator.cancel();
            } catch (RuntimeException ignored) {
                // ignore
            }
            callVibrator = null;
        }
    }

    private void cancelCallAlert() {
        incomingCallId = "";
        incomingCaller = "";
        incomingMedia = "video";
        stopCallRinging();
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.cancel(CALL_NOTIFICATION_ID);
        } catch (RuntimeException ignored) {
            // ignore
        }
    }

    private void prepareCallForeground() {
        try {
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            } else {
                getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
            }
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (RuntimeException ignored) {
            // ignore
        }
    }

    private void handleCallIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!ACTION_CALL_ACCEPT.equals(action)
                && !ACTION_CALL_DECLINE.equals(action)
                && !ACTION_INCOMING_CALL.equals(action)) {
            return;
        }
        prepareCallForeground();
        String callId = intent.getStringExtra("call_id");
        if (callId == null) callId = "";
        if (ACTION_CALL_ACCEPT.equals(action)) {
            cancelCallAlert();
            pendingCallAction = "accept";
            pendingCallActionId = callId;
            callActionAttempts = 0;
            deliverPendingCallAction();
        } else if (ACTION_CALL_DECLINE.equals(action)) {
            cancelCallAlert();
            pendingCallAction = "decline";
            pendingCallActionId = callId;
            callActionAttempts = 0;
            deliverPendingCallAction();
        }
        try {
            intent.setAction(null);
        } catch (RuntimeException ignored) {
            // ignore
        }
    }

    private void deliverPendingCallAction() {
        if (pendingCallAction.isEmpty() || !pageReady || webView == null) return;
        if (callActionAttempts > 60) {
            pendingCallAction = "";
            pendingCallActionId = "";
            callActionAttempts = 0;
            return;
        }
        callActionAttempts++;
        final String action = pendingCallAction;
        final String callId = pendingCallActionId;
        final String js = "(function(){try{return !!(window.__nostrHallNativeCallAction&&window.__nostrHallNativeCallAction('"
                + action + "','" + escapeJs(callId) + "'));}catch(e){return false;}})()";
        final WebView target = webView;
        target.evaluateJavascript(js, value -> {
            if (isJsTrue(value)) {
                if (action.equals(pendingCallAction) && callId.equals(pendingCallActionId)) {
                    pendingCallAction = "";
                    pendingCallActionId = "";
                    callActionAttempts = 0;
                }
            } else {
                mainHandler.postDelayed(this::deliverPendingCallAction, 300);
            }
        });
    }

    // ---------------------------------------------------------------------
    // Downloads: DownloadManager fallback + native chunked JS bridge
    // ---------------------------------------------------------------------

    private final class HallDownloadListener implements DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                    String mimetype, long contentLength) {
            if (url == null) return;
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            if ("blob".equals(scheme) || "data".equals(scheme)) {
                // Guest file downloads are saved through window.NostrHallAndroid by the web app.
                return;
            }
            if ("http".equals(scheme) || "https".equals(scheme)) {
                try {
                    String filename = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    DownloadManager.Request request = new DownloadManager.Request(uri);
                    request.setTitle(filename);
                    request.setDescription("Downloading with Nostr Hall");
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                    DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (manager != null) {
                        manager.enqueue(request);
                        Toast.makeText(MainActivity.this, "Download started", Toast.LENGTH_SHORT).show();
                        return;
                    }
                } catch (RuntimeException ignored) {
                    // fall back to the system browser below
                }
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (RuntimeException ignored) {
                // ignore
            }
        }
    }

    private static String sanitizeDownloadName(String raw) {
        if (raw == null) return "download.bin";
        String cleaned = raw.replaceAll("[\\u0000-\\u001f\\u007f]", "")
                .replaceAll("[\\\\/]+", "_")
                .trim();
        if (cleaned.isEmpty() || cleaned.equals(".") || cleaned.equals("..")) cleaned = "download.bin";
        if (cleaned.length() > 140) cleaned = cleaned.substring(0, 140);
        return cleaned;
    }

    private static String sanitizeMime(String raw) {
        if (raw == null) return "application/octet-stream";
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || !trimmed.matches("^[A-Za-z0-9.+_-]+/[A-Za-z0-9.+_-]+$")) {
            return "application/octet-stream";
        }
        return trimmed;
    }

    private boolean beginNativeDownload(String filename, String mime) {
        synchronized (downloadLock) {
            abortLocked();
            String safeName = sanitizeDownloadName(filename);
            String safeMime = sanitizeMime(mime);
            downloadName = safeName;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    OutputStream out = resolver.openOutputStream(uri);
                    if (out == null) {
                        resolver.delete(uri, null, null);
                        return false;
                    }
                    downloadStream = out;
                    downloadMediaUri = uri;
                    downloadFile = null;
                    downloadActive = true;
                    return true;
                }
                File base = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (base == null) base = new File(getFilesDir(), "downloads");
                if (!base.exists() && !base.mkdirs()) return false;
                File file = uniqueFile(base, safeName);
                downloadFile = file;
                downloadName = file.getName();
                downloadMediaUri = null;
                downloadStream = new FileOutputStream(file);
                downloadActive = true;
                return true;
            } catch (Exception e) {
                abortLocked();
                return false;
            }
        }
    }

    private static File uniqueFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 500; i++) {
            candidate = new File(dir, stem + "-" + i + ext);
            if (!candidate.exists()) return candidate;
        }
        return new File(dir, stem + "-" + System.currentTimeMillis() + ext);
    }

    private boolean appendNativeDownload(String base64) {
        synchronized (downloadLock) {
            if (!downloadActive || downloadStream == null || base64 == null) return false;
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                downloadStream.write(bytes);
                return true;
            } catch (Exception e) {
                return false;
            }
        }
    }

    private String finishNativeDownload() {
        synchronized (downloadLock) {
            if (!downloadActive || downloadStream == null) {
                return "{\"ok\":false,\"error\":\"no active download\"}";
            }
            String name = downloadName;
            String uriString = "";
            try {
                downloadStream.flush();
                downloadStream.close();
                downloadStream = null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && downloadMediaUri != null) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    getContentResolver().update(downloadMediaUri, values, null, null);
                    uriString = downloadMediaUri.toString();
                } else if (downloadFile != null) {
                    uriString = Uri.fromFile(downloadFile).toString();
                    MediaScannerConnection.scanFile(this, new String[]{downloadFile.getAbsolutePath()}, null, null);
                }
                downloadActive = false;
                downloadMediaUri = null;
                downloadFile = null;
                final String toastText = "Saved to Downloads: " + name;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, toastText, Toast.LENGTH_LONG).show());
                JSONObject json = new JSONObject();
                json.put("ok", true);
                json.put("name", name);
                json.put("uri", uriString);
                return json.toString();
            } catch (Exception e) {
                abortLocked();
                try {
                    JSONObject json = new JSONObject();
                    json.put("ok", false);
                    json.put("error", e.getMessage() != null ? e.getMessage() : "write failed");
                    return json.toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false,\"error\":\"write failed\"}";
                }
            }
        }
    }

    private void abortNativeDownload() {
        synchronized (downloadLock) {
            abortLocked();
        }
    }

    private void abortLocked() {
        if (downloadStream != null) {
            try {
                downloadStream.close();
            } catch (IOException ignored) {
                // ignore
            }
            downloadStream = null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && downloadMediaUri != null) {
            try {
                getContentResolver().delete(downloadMediaUri, null, null);
            } catch (RuntimeException ignored) {
                // ignore
            }
        }
        if (downloadFile != null) {
            //noinspection ResultOfMethodCallIgnored
            downloadFile.delete();
        }
        downloadMediaUri = null;
        downloadFile = null;
        downloadActive = false;
    }

    // ---------------------------------------------------------------------
    // JS bridge (window.NostrHallAndroid)
    // ---------------------------------------------------------------------

    private final class Bridge {
        @JavascriptInterface
        public boolean beginDownload(String filename, String mime) {
            return beginNativeDownload(filename, mime);
        }

        @JavascriptInterface
        public boolean appendDownloadChunk(String base64) {
            return appendNativeDownload(base64);
        }

        @JavascriptInterface
        public String finishDownload() {
            return finishNativeDownload();
        }

        @JavascriptInterface
        public void abortDownload() {
            abortNativeDownload();
        }

        @JavascriptInterface
        public void showIncomingCall(String callId, String callerName, String media) {
            final String id = callId == null ? "" : callId;
            final String name = sanitizeCallerName(callerName);
            final String mediaWord = "audio".equals(media) ? "audio" : "video";
            runOnUiThread(() -> showIncomingCallNotification(id, name, mediaWord));
        }

        @JavascriptInterface
        public void cancelIncomingCall(String callId) {
            final String id = callId == null ? "" : callId;
            runOnUiThread(() -> {
                if (id.isEmpty() || incomingCallId.isEmpty() || id.equals(incomingCallId)) {
                    cancelCallAlert();
                }
            });
        }

        @JavascriptInterface
        public String getDeviceInfo() {
            try {
                JSONObject info = new JSONObject();
                info.put("platform", "android");
                info.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                info.put("sdkInt", Build.VERSION.SDK_INT);
                String version = "1.0.0";
                try {
                    version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                } catch (Exception ignored) {
                    // keep fallback
                }
                info.put("appVersion", version);
                return info.toString();
            } catch (Exception e) {
                return "{\"platform\":\"android\"}";
            }
        }
    }
}
