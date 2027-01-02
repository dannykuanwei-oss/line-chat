package tw.scamguard.linkguard;

import android.app.Activity;
import android.app.role.RoleManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.List;

/**
 * 兩個畫面共用：用 WebView 顯示 App 內建的 assets/app.html，
 * 判斷網址的規則（risk.js）和網站、擴充功能是同一份。
 * WebView 不能連網路，只能顯示 App 內建的檔案。
 */
public abstract class WebActivity extends Activity {
    // 轉交連結時優先使用的瀏覽器
    private static final List<String> PREFERRED = Arrays.asList(
            "com.android.chrome", "com.sec.android.app.sbrowser", "com.microsoft.emmx",
            "org.mozilla.firefox", "com.brave.browser", "com.opera.browser");

    protected WebView web;

    /** 給網頁的初始資料：{"mode":"home"|"check","url":"..."} */
    protected abstract JSONObject initialState();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        web.setBackgroundColor(0);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setBlockNetworkLoads(true);          // 不連網路
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "LinkGuard");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;                     // App 內不打開任何外部網頁
            }
        });
        setContentView(web);
        web.loadUrl("file:///android_asset/app.html");
    }

    private SharedPreferences prefs() {
        return getSharedPreferences("linkguard", Context.MODE_PRIVATE);
    }

    /** 這個 App 目前是不是手機的預設瀏覽器 */
    protected boolean isDefaultBrowser() {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/"));
        ResolveInfo r = getPackageManager().resolveActivity(i, PackageManager.MATCH_DEFAULT_ONLY);
        return r != null && r.activityInfo != null && getPackageName().equals(r.activityInfo.packageName);
    }

    /** 找一個「真正的」瀏覽器（不是自己）來打開連結 */
    protected ComponentName findRealBrowser() {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/"));
        i.addCategory(Intent.CATEGORY_BROWSABLE);
        int flags = Build.VERSION.SDK_INT >= 23 ? PackageManager.MATCH_ALL : 0;
        List<ResolveInfo> all = getPackageManager().queryIntentActivities(i, flags);
        ResolveInfo best = null;
        int bestRank = Integer.MAX_VALUE;
        for (ResolveInfo r : all) {
            String pkg = r.activityInfo.packageName;
            if (pkg.equals(getPackageName())) continue;
            int rank = PREFERRED.indexOf(pkg);
            if (rank < 0) rank = PREFERRED.size();
            if (best == null || rank < bestRank) { best = r; bestRank = rank; }
        }
        return best == null ? null : new ComponentName(best.activityInfo.packageName, best.activityInfo.name);
    }

    protected void openInRealBrowser(String url) {
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equals("http") || scheme.equals("https"))) {
            toast("只能打開 http / https 網址");
            return;
        }
        ComponentName browser = findRealBrowser();
        if (browser == null) {
            toast("找不到其他瀏覽器，請先安裝 Chrome");
            return;
        }
        Intent i = new Intent(Intent.ACTION_VIEW, uri);
        i.addCategory(Intent.CATEGORY_BROWSABLE);
        i.setComponent(browser);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            toast("無法打開瀏覽器");
        }
    }

    protected void requestDefaultBrowser() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                RoleManager rm = getSystemService(RoleManager.class);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_BROWSER) && !rm.isRoleHeld(RoleManager.ROLE_BROWSER)) {
                    startActivityForResult(rm.createRequestRoleIntent(RoleManager.ROLE_BROWSER), 1);
                    return;
                }
            }
            startActivity(new Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        web.evaluateJavascript("window.onAppResume && window.onAppResume()", null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("window.onAppResume && window.onAppResume()", null);
    }

    protected void toast(String msg) {
        runOnUiThread(() -> Toast.makeText(this, msg, Toast.LENGTH_LONG).show());
    }

    /** 網頁（app.js）可以呼叫的功能 */
    class Bridge {
        @JavascriptInterface public String initial() { return initialState().toString(); }
        @JavascriptInterface public boolean isDefaultBrowser() { return WebActivity.this.isDefaultBrowser(); }
        @JavascriptInterface public void requestDefaultBrowser() { runOnUiThread(WebActivity.this::requestDefaultBrowser); }
        @JavascriptInterface public void open(String url) {
            runOnUiThread(() -> { openInRealBrowser(url); if (WebActivity.this instanceof GuardActivity) finish(); });
        }
        @JavascriptInterface public void close() { runOnUiThread(WebActivity.this::finish); }
        @JavascriptInterface public String get(String key) { return prefs().getString(key, ""); }
        @JavascriptInterface public void set(String key, String value) { prefs().edit().putString(key, value).apply(); }
        @JavascriptInterface public void toast(String msg) { WebActivity.this.toast(msg); }
    }
}
