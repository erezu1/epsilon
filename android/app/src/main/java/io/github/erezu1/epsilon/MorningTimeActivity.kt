package io.github.erezu1.epsilon

import android.app.Activity
import android.app.TimePickerDialog
import android.os.Bundle
import android.text.format.DateFormat
import android.widget.Toast
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The app shortcut "Morning time": the system's time picker on the time chosen (08:30 at first); Set moves the check. */
class MorningTimeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val now = PicksWorker.morningTime(this)
        val h24 = DateFormat.is24HourFormat(this)
        val d = TimePickerDialog(this, { _, hour, minute ->
            val t = LocalTime.of(hour, minute)
            PicksWorker.setMorningTime(applicationContext, t)
            val shown = t.format(DateTimeFormatter.ofPattern(if (h24) "H:mm" else "h:mm a", Locale.getDefault()))
            Toast.makeText(applicationContext, getString(R.string.morning_set, shown), Toast.LENGTH_LONG).show()
        }, now.hour, now.minute, h24)
        d.setOnDismissListener { finish() }
        d.show()
    }
}
