package io.github.erezu1.epsilon

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After the app is updated: the morning check scheduled again (WorkManager itself handles reboots). */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) PicksWorker.ensureScheduled(context)
    }
}
