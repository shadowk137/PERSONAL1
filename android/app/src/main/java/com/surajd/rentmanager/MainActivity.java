package com.surajd.rentmanager;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** Shows the bundled web app, and gives it the few things a web page cannot do on its own. */
public class MainActivity extends Activity {
    private static final int SAVE = 1, OPEN = 2, NOTIFY = 3;
    // Reserved by Google for in-app content: never reaches the network, and gives the page a fixed https origin
    // so its stored records survive app updates. Do not change it.
    private static final String HOST = "appassets.androidplatform.net";
    private static final String START = "https://" + HOST + "/index.html";

    private WebView web;
    private FrameLayout root;
    private String pendingSave;
    private ValueCallback<Uri[]> pendingOpen;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.bg));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            return v.onApplyWindowInsets(insets);
        });
        root.setFitsSystemWindows(Build.VERSION.SDK_INT < 30);
        setContentView(root);
        openWeb();
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void openWeb() {
        web = new WebView(this);
        // Transparent, so that the page margins of a printed receipt stay white.
        web.setBackgroundColor(Color.TRANSPARENT);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Files());
        web.addJavascriptInterface(new Bridge(), "NativeApp");
        root.addView(web);
        web.loadUrl(START);
    }

    private void goBack() {
        web.evaluateJavascript("window.appBack ? appBack() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        root.setBackgroundColor(getColor(R.color.bg));
        root.requestApplyInsets();
    }

    @Override
    protected void onDestroy() {
        root.removeAllViews();
        web.destroy();
        super.onDestroy();
    }

    private void tell(String type, boolean ok) {
        web.evaluateJavascript("window.onNativeEvent && onNativeEvent('" + type + "'," + ok + ")", null);
    }

    private void start(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app on this phone can open that.", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == OPEN && pendingOpen != null) {
            pendingOpen.onReceiveValue(uri == null ? null : new Uri[]{uri});
            pendingOpen = null;
        } else if (request == SAVE) {
            String text = pendingSave;
            pendingSave = null;
            if (uri == null) return;
            boolean ok = false;
            if (text != null) {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out != null) {
                        out.write(text.getBytes(StandardCharsets.UTF_8));
                        ok = true;
                    }
                } catch (IOException | SecurityException e) {
                    ok = false;
                }
            }
            tell("saved", ok);
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        if (request == NOTIFY) tell("notifications", results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    private final class Pages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!HOST.equals(uri.getHost())) return null;
            String name = uri.getLastPathSegment() == null ? "index.html" : uri.getLastPathSegment();
            String type = name.endsWith(".html") ? "text/html" : name.endsWith(".css") ? "text/css"
                    : name.endsWith(".js") ? "text/javascript" : name.endsWith(".png") ? "image/png" : "application/octet-stream";
            try {
                return new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, getAssets().open(name));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Collections.emptyMap(), null);
            }
        }

        /** Only the bundled app opens in here. Links go to the phone's own apps. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (HOST.equals(uri.getHost()) && "https".equals(uri.getScheme())) return false;
            if ("https".equals(uri.getScheme())) start(new Intent(Intent.ACTION_VIEW, uri));
            else if ("tel".equals(uri.getScheme())) start(new Intent(Intent.ACTION_DIAL, uri));
            return true;
        }

        /** Android may stop the page's process to free memory. Reload instead of crashing. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            root.removeAllViews();
            view.destroy();
            openWeb();
            return true;
        }
    }

    private final class Files extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingOpen != null) pendingOpen.onReceiveValue(null);
            pendingOpen = callback;
            try {
                startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(wantsPdf(params) ? "application/pdf" : "*/*"), OPEN);
                return true;
            } catch (ActivityNotFoundException e) {
                pendingOpen = null;
                return false;
            }
        }
    }

    private static boolean wantsPdf(WebChromeClient.FileChooserParams params) {
        String[] types = params.getAcceptTypes();
        return types != null && types.length > 0 && "application/pdf".equals(types[0]);
    }

    /** Called from app.js as NativeApp.*, on a background thread. */
    private final class Bridge {
        @JavascriptInterface
        public void saveFile(String name, String text) {
            runOnUiThread(() -> {
                pendingSave = text;
                try {
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("application/json").putExtra(Intent.EXTRA_TITLE, name), SAVE);
                } catch (ActivityNotFoundException e) {
                    tell("saved", false);
                }
            });
        }

        @JavascriptInterface
        public void print(String title) {
            runOnUiThread(() -> getSystemService(PrintManager.class)
                    .print(title, web.createPrintDocumentAdapter(title), new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()));
        }

        @JavascriptInterface
        public void openPdf(String name, String base64) {
            Uri uri;
            try {
                uri = PdfProvider.put(MainActivity.this, name, Base64.decode(base64, Base64.DEFAULT));
            } catch (IOException e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Could not open the PDF. Free some storage and try again.", Toast.LENGTH_LONG).show());
                return;
            }
            runOnUiThread(() -> start(new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/pdf").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)));
        }

        @JavascriptInterface
        public void shareText(String text) {
            runOnUiThread(() -> start(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null)));
        }

        @JavascriptInterface
        public void setReminders(String json) {
            ReminderReceiver.save(getApplicationContext(), json);
        }

        @JavascriptInterface
        public boolean notificationsAllowed() {
            return getSystemService(NotificationManager.class).areNotificationsEnabled();
        }

        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(() -> {
                if (notificationsAllowed()) tell("notifications", true);
                else if (Build.VERSION.SDK_INT >= 33 && (!getPreferences(MODE_PRIVATE).getBoolean("asked", false)
                        || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
                    getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY);
                } else start(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
            });
        }

        @JavascriptInterface
        public void testNotification() {
            if (notificationsAllowed()) ReminderReceiver.show(MainActivity.this, "Reminders are working", "You will be told here when rent is unpaid.");
            else requestNotifications();
        }
    }
}
