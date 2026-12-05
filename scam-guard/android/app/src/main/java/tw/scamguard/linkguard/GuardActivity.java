package tw.scamguard.linkguard;

import android.net.Uri;

import org.json.JSONException;
import org.json.JSONObject;

/** 在其他 App 點連結時會打開這個畫面：先檢查，再決定要不要交給真正的瀏覽器 */
public class GuardActivity extends WebActivity {
    @Override
    protected JSONObject initialState() {
        JSONObject o = new JSONObject();
        try {
            Uri u = getIntent() == null ? null : getIntent().getData();
            o.put("mode", "check");
            o.put("url", u == null ? "" : u.toString());
            o.put("isDefault", isDefaultBrowser());
        } catch (JSONException ignored) { }
        return o;
    }
}
