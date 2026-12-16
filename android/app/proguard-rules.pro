# Keep the JavaScript bridges when minification is enabled for release builds.
-keepclassmembers class com.nostrhall.app.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
