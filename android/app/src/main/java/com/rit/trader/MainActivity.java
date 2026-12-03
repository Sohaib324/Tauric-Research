package com.rit.trader;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RitServicePlugin.class);
        super.onCreate(savedInstanceState);
    }

    /**
     * Keep the bot's JavaScript running when the app goes to the background.
     * The foreground service keeps the process alive; this keeps the WebView's timers alive.
     */
    @Override
    public void onPause() {
        super.onPause();
        if (RitService.isRunning() && getBridge() != null) {
            WebView wv = getBridge().getWebView();
            if (wv != null) {
                wv.onResume();
                wv.resumeTimers();
            }
        }
    }
}
