package io.github.erezu1.epsilon

import android.app.Application

class EpsilonApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notify.createChannel(this)
        Updates.createChannel(this)
        PicksWorker.ensureScheduled(this)
    }
}
