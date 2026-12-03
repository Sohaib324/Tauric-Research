package com.rit.trader;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "RitService")
public class RitServicePlugin extends Plugin {

    private Intent intent(PluginCall call) {
        Intent i = new Intent(getContext(), RitService.class);
        i.putExtra(RitService.EXTRA_TITLE, call.getString("title", "RIT bot running"));
        i.putExtra(RitService.EXTRA_TEXT, call.getString("text", "Watching smart wallets"));
        return i;
    }

    @PluginMethod
    public void start(PluginCall call) {
        try {
            ContextCompat.startForegroundService(getContext(), intent(call));
            call.resolve();
        } catch (Exception e) {
            call.reject("could not start service: " + e.getMessage());
        }
    }

    @PluginMethod
    public void update(PluginCall call) {
        if (!RitService.isRunning()) { call.resolve(); return; }
        try {
            getContext().startService(intent(call));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), RitService.class));
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("running", RitService.isRunning());
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        boolean ignoring = Build.VERSION.SDK_INT < 23 || (pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        r.put("batteryUnrestricted", ignoring);
        call.resolve(r);
    }

    /** Opens the system dialog that lets the user exempt RIT from battery optimisation. */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        }
    }
}
