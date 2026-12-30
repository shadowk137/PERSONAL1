package com.surajd.rentmanager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDateTime;
import java.time.YearMonth;

/** Works out who owes rent, from the summary the web app hands over. No Android classes, so it is unit tested. */
final class Reminders {
    final boolean on;
    private final int day;
    private final int hour;
    private final JSONArray tenants;

    Reminders(String json) throws JSONException {
        JSONObject o = new JSONObject(json);
        on = o.optBoolean("on");
        day = Math.max(1, Math.min(28, o.optInt("day", 5)));
        hour = Math.max(0, Math.min(23, o.optInt("hour", 10)));
        tenants = o.optJSONArray("tenants") == null ? new JSONArray() : o.getJSONArray("tenants");
    }

    /** The next daily check after now. The check itself decides whether anything is due. */
    LocalDateTime next(LocalDateTime now) {
        LocalDateTime at = now.toLocalDate().atTime(hour, 0);
        return at.isAfter(now) ? at : at.plusDays(1);
    }

    boolean started(LocalDateTime now) {
        return on && now.getDayOfMonth() >= day;
    }

    /** {number of tenants who still owe, total owed} for the month. */
    double[] owed(YearMonth month) {
        String period = month.toString();
        int count = 0;
        double total = 0;
        for (int i = 0; i < tenants.length(); i++) {
            JSONObject t = tenants.optJSONObject(i);
            if (t == null) continue;
            String from = t.optString("from"), to = t.optString("to");
            if (!from.isEmpty() && from.compareTo(period) > 0) continue;
            if (!to.isEmpty() && to.compareTo(period) < 0) continue;
            JSONObject balances = t.optJSONObject("balances");
            double balance = balances != null && balances.has(period) ? balances.optDouble(period, 0) : t.optDouble("due", 0);
            if (balance > 0) {
                count++;
                total += balance;
            }
        }
        return new double[]{count, total};
    }
}
