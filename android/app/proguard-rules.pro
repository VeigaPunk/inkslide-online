# The page calls these by name through window.InkslideHost.
-keepclassmembers class io.github.veigapunk.inkslide.HostBridge {
    @android.webkit.JavascriptInterface <methods>;
}
