package tw.scamguard.linkguard;

import android.content.Intent;

import org.json.JSONException;
import org.json.JSONObject;

/** 主畫面；也接收別的 App「分享」過來的文字（裡面的網址會被檢查） */
public class MainActivity extends WebActivity {
    @Override
    protected JSONObject initialState() {
        JSONObject o = new JSONObject();
        try {
            o.put("mode", "home");
            Intent i = getIntent();
            if (i != null && Intent.ACTION_SEND.equals(i.getAction())) {
                String text = i.getStringExtra(Intent.EXTRA_TEXT);
                o.put("shared", text == null ? "" : text);
            }
        } catch (JSONException ignored) { }
        return o;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        web.reload();
    }
}
