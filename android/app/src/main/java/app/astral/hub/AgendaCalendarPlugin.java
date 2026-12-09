package app.astral.hub;

import android.Manifest;
import android.app.Activity;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.TimeZone;
import org.json.JSONException;
import org.json.JSONObject;

// Writes the events the web layer lists and removes only events that carry this app's own marker.
// What belongs in the calendar is decided in shared/agenda-calendar.mjs; this class only performs the writes.
@CapacitorPlugin(name = "AgendaCalendar", permissions = {
    @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR })
})
public class AgendaCalendarPlugin extends Plugin {
    private static final String MARKER = "由星屿同步";
    private static final int EVENT_LIMIT = 1200, TITLE_LIMIT = 160, NOTES_LIMIT = 2000, CHUNK = 400;
    private static final long LATEST_TIME = 253402300799000L;

    @PluginMethod public void status(PluginCall call) {
        try {
            JSObject result = new JSObject();
            boolean granted = getPermissionState("calendar") == PermissionState.GRANTED;
            result.put("granted", granted);
            JSArray calendars = new JSArray();
            if (granted) {
                String[] columns = { CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME,
                    CalendarContract.Calendars.ACCOUNT_NAME, CalendarContract.Calendars.ACCOUNT_TYPE };
                String selection = CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + ">=" + CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR
                    + " AND " + CalendarContract.Calendars.VISIBLE + "=1";
                List<FoundCalendar> found = new ArrayList<>();
                try (Cursor cursor = resolver().query(CalendarContract.Calendars.CONTENT_URI, columns, selection, null, null)) {
                    while (cursor != null && cursor.moveToNext()) {
                        String name = cursor.getString(1), account = cursor.getString(2), type = cursor.getString(3);
                        // Most of a phone's own calendars have no display name; the account tells them apart.
                        String label = name != null && !name.trim().isEmpty() ? name.trim()
                            : account != null && !account.trim().isEmpty() ? account.trim() : "未命名的日历";
                        JSObject calendar = new JSObject();
                        calendar.put("id", String.valueOf(cursor.getLong(0)));
                        calendar.put("name", label);
                        boolean local = account == null || "LOCAL".equalsIgnoreCase(type);
                        calendar.put("local", local);
                        found.add(new FoundCalendar(cursor.getLong(0), local, calendar));
                    }
                }
                // The phone's own calendars come first, the oldest ones before those that other applications
                // added later, so that the first of them is the calendar a person usually means.
                found.sort(Comparator.comparingInt((FoundCalendar item) -> item.local ? 0 : 1).thenComparingLong((item) -> item.id));
                for (FoundCalendar item : found) calendars.put(item.calendar);
            }
            result.put("calendars", calendars);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("读取手机日历失败。", "failed");
        }
    }

    @PluginMethod public void requestPermission(PluginCall call) {
        try {
            if (getPermissionState("calendar") == PermissionState.GRANTED) { call.resolve(new JSObject().put("granted", true)); return; }
        } catch (Exception ignored) { }
        requestPermissionForAlias("calendar", call, "calendarPermission");
    }

    @PermissionCallback private void calendarPermission(PluginCall call) {
        try { call.resolve(new JSObject().put("granted", getPermissionState("calendar") == PermissionState.GRANTED)); }
        catch (Exception e) { call.reject("无法确认日历权限。"); }
    }

    @PluginMethod public void existing(PluginCall call) {
        try {
            JSArray found = new JSArray();
            for (List<String> part : chunks(ids(call))) {
                try (Cursor cursor = resolver().query(CalendarContract.Events.CONTENT_URI, new String[] { CalendarContract.Events._ID },
                        CalendarContract.Events._ID + " IN (" + placeholders(part.size()) + ") AND " + CalendarContract.Events.DELETED + "=0",
                        part.toArray(new String[0]), null)) {
                    while (cursor != null && cursor.moveToNext()) found.put(String.valueOf(cursor.getLong(0)));
                }
            }
            call.resolve(new JSObject().put("ids", found));
        } catch (IllegalArgumentException e) {
            call.reject("日程编号不正确。");
        } catch (Exception e) {
            call.reject("读取手机日历失败。", "failed");
        }
    }

    @PluginMethod public void insert(PluginCall call) {
        try {
            ContentValues values = eventValues(call);
            Long calendarId = number(call.getData(), "calendarId", 1, Long.MAX_VALUE);
            if (calendarId == null) throw new IllegalArgumentException("calendar");
            values.put(CalendarContract.Events.CALENDAR_ID, calendarId);
            Uri uri = resolver().insert(CalendarContract.Events.CONTENT_URI, values);
            if (uri == null) { call.reject("系统没有写入这条日程。", "unsupported"); return; }
            long id = Long.parseLong(uri.getLastPathSegment());
            reminders(id, reminderMinutes(call));
            call.resolve(new JSObject().put("id", String.valueOf(id)));
        } catch (IllegalArgumentException | JSONException e) {
            call.reject("日程内容不正确。");
        } catch (Exception e) {
            call.reject("系统不允许星屿写入日历。", "unsupported");
        }
    }

    // An event that no longer carries the marker was changed by someone else and is left alone.
    @PluginMethod public void update(PluginCall call) {
        try {
            ContentValues values = eventValues(call);
            Long id = number(call.getData(), "eventId", 1, Long.MAX_VALUE);
            if (id == null) throw new IllegalArgumentException("eventId");
            int rows = owned(id) ? resolver().update(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), values, null, null) : 0;
            if (rows > 0) reminders(id, reminderMinutes(call));
            call.resolve(new JSObject().put("updated", rows > 0));
        } catch (IllegalArgumentException | JSONException e) {
            call.reject("日程内容不正确。");
        } catch (Exception e) {
            call.reject("系统不允许星屿修改这条日程。", "unsupported");
        }
    }

    @PluginMethod public void remove(PluginCall call) {
        int removed = 0;
        try {
            for (String id : ids(call)) {
                long eventId = Long.parseLong(id);
                if (owned(eventId)) removed += resolver().delete(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId), null, null);
            }
        } catch (IllegalArgumentException e) {
            call.reject("日程编号不正确。");
            return;
        } catch (Exception e) {
            // Reported as a failure so that the web layer keeps every id on record and tries again.
            call.reject("系统不允许星屿删除日程。", "unsupported");
            return;
        }
        try { call.resolve(new JSObject().put("removed", removed)); }
        catch (Exception e) { call.reject("无法确认删除结果。"); }
    }

    @PluginMethod public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        getActivity().runOnUiThread(() -> {
            try { getActivity().startActivity(intent); call.resolve(); }
            catch (Exception e) { call.reject("无法打开系统设置。"); }
        });
    }

    // The fallback for phones that refuse direct writes: the system calendar editor, filled in, saves on its own.
    @PluginMethod public void openEditor(PluginCall call) {
        final ContentValues values;
        try { values = eventValues(call); }
        catch (IllegalArgumentException | JSONException e) { call.reject("日程内容不正确。"); return; }
        boolean allDay = values.getAsInteger(CalendarContract.Events.ALL_DAY) == 1;
        Intent intent = new Intent(Intent.ACTION_INSERT).setData(CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, values.getAsString(CalendarContract.Events.TITLE))
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, values.getAsLong(CalendarContract.Events.DTSTART))
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, values.getAsLong(CalendarContract.Events.DTEND))
            .putExtra(CalendarContract.Events.ALL_DAY, allDay)
            .putExtra(CalendarContract.Events.DESCRIPTION, values.getAsString(CalendarContract.Events.DESCRIPTION));
        if (!allDay) intent.putExtra(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().getID());
        getActivity().runOnUiThread(() -> {
            try { startActivityForResult(call, intent, "editorResult"); }
            catch (Exception e) { call.reject("这台手机没有可以新建日程的日历应用。"); }
        });
    }

    @ActivityCallback private void editorResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try { call.resolve(new JSObject().put("saved", result != null && result.getResultCode() == Activity.RESULT_OK)); }
        catch (Exception e) { call.reject("无法确认日程是否保存。"); }
    }

    private android.content.ContentResolver resolver() { return getContext().getContentResolver(); }

    private boolean owned(long id) {
        String[] columns = { CalendarContract.Events.DESCRIPTION };
        try (Cursor cursor = resolver().query(ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, id), columns, null, null, null)) {
            if (cursor == null || !cursor.moveToNext()) return false;
            String description = cursor.getString(0);
            return description != null && description.contains(MARKER);
        }
    }

    // Zero or absent means this app sets no reminder; the calendar app may still apply its own default.
    // A reminder that cannot be saved is not worth failing the whole event over.
    private void reminders(long id, Integer minutes) {
        try {
            resolver().delete(CalendarContract.Reminders.CONTENT_URI, CalendarContract.Reminders.EVENT_ID + "=?", new String[] { String.valueOf(id) });
            if (minutes == null || minutes == 0) return;
            ContentValues reminder = new ContentValues();
            reminder.put(CalendarContract.Reminders.EVENT_ID, id);
            reminder.put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT);
            reminder.put(CalendarContract.Reminders.MINUTES, minutes);
            resolver().insert(CalendarContract.Reminders.CONTENT_URI, reminder);
        } catch (Exception ignored) { }
    }

    private static ContentValues eventValues(PluginCall call) throws JSONException {
        JSObject event = call.getObject("event", new JSObject());
        String title = text(event, "title", TITLE_LIMIT, true), notes = text(event, "notes", NOTES_LIMIT, false);
        Long begin = number(event, "begin", 0, LATEST_TIME), end = number(event, "end", 0, LATEST_TIME);
        Object allDay = event.get("allDay");
        Integer minutes = reminderMinutes(call);
        if (title == null || notes == null || begin == null || end == null || end <= begin || !(allDay instanceof Boolean) || minutes < 0)
            throw new IllegalArgumentException("event");
        boolean wholeDay = (Boolean) allDay;
        String description = notes.trim();
        ContentValues values = new ContentValues();
        values.put(CalendarContract.Events.TITLE, title.trim());
        values.put(CalendarContract.Events.DTSTART, begin);
        values.put(CalendarContract.Events.DTEND, end);
        values.put(CalendarContract.Events.ALL_DAY, wholeDay ? 1 : 0);
        values.put(CalendarContract.Events.EVENT_TIMEZONE, wholeDay ? "UTC" : TimeZone.getDefault().getID());
        values.put(CalendarContract.Events.DESCRIPTION, description.isEmpty() ? MARKER : description + "\n\n" + MARKER);
        return values;
    }

    private static Integer reminderMinutes(PluginCall call) throws JSONException {
        Object value = call.getObject("event", new JSObject()).get("reminderMinutes");
        // Absent and null both mean that no reminder is set.
        if (value == null || value == JSONObject.NULL) return 0;
        if (!(value instanceof Number)) return -1;
        int minutes = ((Number) value).intValue();
        return minutes < 1 || minutes > 43_200 ? -1 : minutes;
    }

    private static String text(JSObject object, String key, int limit, boolean required) throws JSONException {
        Object value = object.get(key);
        if (value == null) return required ? null : "";
        if (!(value instanceof String) || ((String) value).length() > limit) return null;
        String string = ((String) value).trim();
        return required && string.isEmpty() ? null : string;
    }

    private static Long number(JSObject object, String key, long min, long max) throws JSONException {
        Object value = object.get(key);
        long result;
        // Times arrive as numbers; the web layer keeps calendar and event identifiers as strings of digits.
        if (value instanceof Number) result = ((Number) value).longValue();
        else if (value instanceof String && ((String) value).matches("[1-9]\\d{0,18}")) result = Long.parseLong((String) value);
        else return null;
        return result < min || result > max ? null : result;
    }

    private static final class FoundCalendar {
        final long id;
        final boolean local;
        final JSObject calendar;
        FoundCalendar(long id, boolean local, JSObject calendar) { this.id = id; this.local = local; this.calendar = calendar; }
    }

    private static List<String> ids(PluginCall call) throws JSONException {
        JSArray array = call.getArray("ids", new JSArray());
        List<Object> values = array == null ? List.of() : array.toList();
        if (values.size() > EVENT_LIMIT) throw new IllegalArgumentException("ids");
        List<String> ids = new ArrayList<>();
        for (Object value : values) {
            String id = value instanceof Number ? Long.toString(((Number) value).longValue()) : value instanceof String ? (String) value : null;
            if (id == null || !id.matches("[1-9]\\d{0,19}")) throw new IllegalArgumentException("ids");
            ids.add(id);
        }
        return ids;
    }

    private static List<List<String>> chunks(List<String> ids) {
        List<List<String>> parts = new ArrayList<>();
        for (int start = 0; start < ids.size(); start += CHUNK) parts.add(ids.subList(start, Math.min(ids.size(), start + CHUNK)));
        return parts;
    }

    private static String placeholders(int count) {
        StringBuilder out = new StringBuilder();
        for (int index = 0; index < count; index++) out.append(index == 0 ? "?" : ",?");
        return out.toString();
    }
}
