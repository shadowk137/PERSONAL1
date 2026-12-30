package com.surajd.rentmanager;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONException;

import java.text.NumberFormat;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.ZoneId;
import java.util.Locale;

/** Daily rent check. Runs with the app closed and is set again after a restart, update or clock change. */
public class ReminderReceiver extends BroadcastReceiver {
    private static final String CHECK = "com.surajd.rentmanager.CHECK";
    private static final String CHANNEL = "rent";

    @Override
    public void onReceive(Context context, Intent intent) {
        Reminders r = load(context);
        if (r == null) return;
        LocalDateTime now = LocalDateTime.now();
        if (CHECK.equals(intent.getAction()) && r.started(now)) {
            double[] owed = r.owed(YearMonth.from(now));
            if (owed[0] > 0) {
                int n = (int) owed[0];
                show(context, n == 1 ? "1 tenant has rent due" : n + " tenants have rent due", rupees(owed[1]) + " still to collect this month");
            }
        }
        schedule(context);
    }

    static void save(Context context, String json) {
        prefs(context).edit().putString("data", json).apply();
        schedule(context);
    }

    static void schedule(Context context) {
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent check = PendingIntent.getBroadcast(context, 1, new Intent(context, ReminderReceiver.class).setAction(CHECK),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Reminders r = load(context);
        if (r == null || !r.on) {
            alarms.cancel(check);
            return;
        }
        long at = r.next(LocalDateTime.now()).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        // Allowed in battery-saving sleep. Android may deliver it up to about an hour late.
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, check);
    }

    static void show(Context context, String title, String text) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Rent reminders", NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(context, 2, new Intent(context, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        manager.notify(1, new Notification.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_notify).setColor(context.getColor(R.color.night))
                .setContentTitle(title).setContentText(text).setContentIntent(open).setAutoCancel(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE).build());
    }

    private static String rupees(double amount) {
        NumberFormat f = NumberFormat.getInstance(new Locale("en", "IN"));
        f.setMaximumFractionDigits(0);
        return "₹" + f.format(amount);
    }

    private static Reminders load(Context context) {
        try {
            String json = prefs(context).getString("data", null);
            return json == null ? null : new Reminders(json);
        } catch (JSONException e) {
            return null;
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("reminders", Context.MODE_PRIVATE);
    }
}
