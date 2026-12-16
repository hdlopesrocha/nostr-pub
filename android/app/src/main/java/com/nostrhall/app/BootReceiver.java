package com.nostrhall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the foreground call listener after device reboot if the app was used before. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        boolean enabled = context.getSharedPreferences(CallListenerService.PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(CallListenerService.PREF_ENABLED, false);
        if (!enabled) return;
        try {
            CallListenerService.start(context);
        } catch (RuntimeException ignored) {
            // Background-start limits (e.g. OEM policies) — user can open the app to restart.
        }
    }
}
