package io.github.veigapunk.inkslide;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.webkit.JavascriptInterface;

/** window.InkslideHost: the only object the app injects into the page. Its methods run on a WebView binder thread. */
final class HostBridge {
    static final String NAME = "InkslideHost";
    /** A track the page accepts is at most 256 KB (src/share.js); a link to one can be longer, so allow some room. */
    private static final int MAX_TEXT_CHARS = 1 << 20;

    private final MainActivity activity;

    HostBridge(MainActivity activity) {
        this.activity = activity;
    }

    /** The public web build, ending in "/": track links copied in the app point at it, not at the app's own page. */
    @JavascriptInterface
    public String publicUrl() {
        return BuildConfig.PUBLIC_URL;
    }

    /** The app's version name, for example "1.0.0". */
    @JavascriptInterface
    public String version() {
        return BuildConfig.VERSION_NAME;
    }

    /** Save .txt: asks the system file picker where to save the track, then writes it there. */
    @JavascriptInterface
    public void saveText(String name, String text) {
        if (text == null || text.length() > MAX_TEXT_CHARS) return;
        final String file = name == null || name.trim().isEmpty() ? "inkslide-track.txt" : name.trim();
        activity.runOnUiThread(() -> {
            if (!activity.isFinishing() && !activity.isDestroyed()) activity.saveText(file, text);
        });
    }

    /** Opens the Android share sheet with the given text (a track link when the clipboard refuses it). */
    @JavascriptInterface
    public void share(String text) {
        if (text == null || text.isEmpty() || text.length() > MAX_TEXT_CHARS) return;
        activity.runOnUiThread(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
            try {
                activity.startActivity(Intent.createChooser(send, activity.getString(R.string.share_title)));
            } catch (ActivityNotFoundException ignored) {
                // No share target at all: nothing to open.
            }
        });
    }
}
