package io.github.veigapunk.inkslide;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * One full-screen WebView showing the game's bundled web files at https://appassets.androidplatform.net/.
 *
 * Back closes the open dialog or ends a ride (the page's own Esc); anywhere else it sends the app to the background
 * like Home, so the drawing on the page is never lost to a stray press. Opening and saving track files go through the
 * system file picker, which needs no storage permission.
 */
public final class MainActivity extends Activity {
    private static final String ASSET_HOST = WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String START_URL = "https://" + ASSET_HOST + "/index.html";
    private static final int DESK = 0xFF2B211C;
    private static final int REQUEST_OPEN = 1;
    private static final int REQUEST_SAVE = 2;
    /**
     * Back as the page understands it: with a dialog open or a ride running, the same Escape the keyboard sends (it
     * closes the dialog or returns to the editor) and "done"; otherwise "leave".
     */
    private static final String BACK = "(function(){try{var g=window.__omGame;if(!g)return 'leave';"
            + "var open=document.querySelector('#stage .modal:not([hidden])');"
            + "if(!open&&g.getState().mode!=='ride')return 'leave';"
            + "(document.activeElement||document.body).dispatchEvent(new KeyboardEvent('keydown',"
            + "{key:'Escape',code:'Escape',bubbles:true,cancelable:true}));return 'done';}catch(e){return 'leave';}})()";

    private WebView webView;
    private WebViewAssetLoader assets;
    /** The page's open-file request while the system picker is showing. */
    private ValueCallback<Uri[]> pendingOpen;
    /** The track text waiting for the save picker to name a file. */
    private String pendingSave;
    private String pendingSaveName;
    /** Serial background writer for Save .txt so a slow or cloud document provider never blocks the UI thread. */
    private final ExecutorService saveExecutor = Executors.newSingleThreadExecutor();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        webView = createWebView();
        setContentView(createRoot(webView));
        hideSystemBars();

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        webView.loadUrl(START_URL);
    }

    /**
     * The WebView's parent. With the system bars hidden the window draws edge to edge, so Android no longer resizes it
     * for the soft keyboard (adjustResize): the root pads itself by the keyboard's height instead, so the page shrinks
     * above the keyboard and the track name or paste box stays in view.
     */
    private View createRoot(WebView view) {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(DESK);
        root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int keyboard = Build.VERSION.SDK_INT >= 30 ? insets.getInsets(WindowInsets.Type.ime()).bottom : legacyKeyboard(insets);
            v.setPadding(0, 0, 0, keyboard);
            return insets;
        });
        return root;
    }

    @SuppressWarnings("deprecation")
    private static int legacyKeyboard(WindowInsets insets) {
        // Android 8-10 in immersive mode: the only bottom system window inset left is the keyboard.
        return insets.getSystemWindowInsetBottom();
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private WebView createWebView() {
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        WebView view = new WebView(this);
        view.setBackgroundColor(DESK);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setVerticalScrollBarEnabled(false);
        view.setHorizontalScrollBarEnabled(false);

        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        // Drafts, the gallery, bests and stamps live in localStorage.
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setGeolocationEnabled(false);
        // The stage is a fixed 960x540 layout: the system font scale must not reflow it.
        s.setTextZoom(100);
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false);
        }

        // Injected before any of the page's scripts run, on every page load.
        view.addJavascriptInterface(new HostBridge(this), HostBridge.NAME);
        view.setWebChromeClient(new GameChrome());
        view.setWebViewClient(new GameClient());
        return view;
    }

    private final class GameClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!isAppAsset(url)) return null;
            WebResourceResponse response = assets.shouldInterceptRequest(url);
            // A missing bundled file is a 404 here, never a request to the real appassets host.
            return response != null ? response
                    : new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (isAppAsset(url)) return false;
            // Everything else leaves the app: a link the player tapped opens in the system browser; scripted
            // navigation elsewhere is dropped.
            if (request.isForMainFrame() && request.hasGesture()) openExternally(url);
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The renderer died (crash or memory pressure): start over with a fresh WebView. The draft is in storage.
            if (view == webView) {
                webView = null;
                if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
                view.destroy();
                recreate();
            }
            return true;
        }
    }

    /** Open .txt file and Import .txt (an input type=file in the page): the system document picker for text files. */
    private final class GameChrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingOpen != null) pendingOpen.onReceiveValue(null);
            pendingOpen = callback;
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("text/*");
            try {
                startActivityForResult(pick, REQUEST_OPEN);
            } catch (ActivityNotFoundException e) {
                pendingOpen = null;
                Toast.makeText(MainActivity.this, R.string.no_picker, Toast.LENGTH_SHORT).show();
                return false;
            }
            return true;
        }
    }

    /** Save .txt: the system picker names the file, then the track text is written to it in the background. Called on the UI thread. */
    void saveText(String name, String text) {
        pendingSave = text;
        pendingSaveName = name;
        Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            startActivityForResult(create, REQUEST_SAVE);
        } catch (ActivityNotFoundException e) {
            pendingSave = pendingSaveName = null;
            Toast.makeText(this, R.string.no_picker, Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_OPEN) {
            ValueCallback<Uri[]> callback = pendingOpen;
            pendingOpen = null;
            if (callback == null) return;
            Uri picked = resultCode == RESULT_OK && data != null ? data.getData() : null;
            callback.onReceiveValue(picked != null ? new Uri[] {picked} : null);
        } else if (requestCode == REQUEST_SAVE) {
            String text = pendingSave, name = pendingSaveName;
            pendingSave = pendingSaveName = null;
            Uri target = resultCode == RESULT_OK && data != null ? data.getData() : null;
            if (text == null || target == null) return;
            saveExecutor.execute(() -> {
                try (OutputStream out = getContentResolver().openOutputStream(target, "wt")) {
                    if (out == null) throw new java.io.IOException("no stream");
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                } catch (Exception e) {
                    runOnUiThread(() -> {
                        if (!isFinishing() && !isDestroyed()) Toast.makeText(this, R.string.save_failed, Toast.LENGTH_LONG).show();
                    });
                    return;
                }
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) Toast.makeText(this, getString(R.string.saved, name), Toast.LENGTH_SHORT).show();
                });
            });
        }
    }

    private static boolean isAppAsset(Uri url) {
        return "https".equals(url.getScheme()) && ASSET_HOST.equals(url.getHost());
    }

    void openExternally(Uri url) {
        String scheme = url.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show();
        }
    }

    /** Back: the page closes a dialog or ends a ride when one is showing; otherwise the app goes to the background. */
    private void back() {
        if (webView == null) {
            moveTaskToBack(true);
            return;
        }
        webView.evaluateJavascript(BACK, answer -> {
            if (!"\"done\"".equals(answer) && !isFinishing()) moveTaskToBack(true);
        });
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        // Android 12L and older; 13+ uses the OnBackInvokedCallback registered in onCreate.
        back();
    }

    private void hideSystemBars() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController c = window.getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            legacyImmersive(window.getDecorView());
        }
    }

    @SuppressWarnings("deprecation")
    private static void legacyImmersive(View decor) {
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        // Hides the page (visibilitychange): the game pauses a running ride, stops its music and suspends audio, and
        // picks them up again when the app comes back.
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        saveExecutor.shutdown();
        if (pendingOpen != null) {
            pendingOpen.onReceiveValue(null);
            pendingOpen = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
