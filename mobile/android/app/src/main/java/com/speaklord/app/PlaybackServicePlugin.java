package com.speaklord.app;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * App-local Capacitor plugin: starts/stops {@link PlaybackForegroundService}.
 * JS side: src/app/features/audio-player/services/playback-service.plugin.ts (no-op on iOS/web).
 */
@CapacitorPlugin(
    name = "PlaybackService",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class PlaybackServicePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        // Android 13+: without this permission the service still runs, but its notification is hidden.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) {
            requestPermissionForAlias("notifications", call, "afterPermission");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        startService(call);
    }

    private void startService(PluginCall call) {
        try {
            Intent intent = new Intent(getContext(), PlaybackForegroundService.class)
                .putExtra(PlaybackForegroundService.EXTRA_TITLE, call.getString("title"))
                .putExtra(PlaybackForegroundService.EXTRA_TEXT, call.getString("text"));
            ContextCompat.startForegroundService(getContext(), intent);
            call.resolve();
        } catch (Exception e) {
            // e.g. ForegroundServiceStartNotAllowedException when called from the background (Android 12+).
            call.reject("Could not start playback service: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), PlaybackForegroundService.class));
        call.resolve();
    }
}
