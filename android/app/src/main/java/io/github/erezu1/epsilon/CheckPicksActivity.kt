package io.github.erezu1.epsilon

import android.app.Activity
import android.os.Bundle
import android.widget.Toast

/** The app shortcut "Check picks now": one check at once (it tells what it found), then away. */
class CheckPicksActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PicksWorker.checkNow(this)
        Toast.makeText(this, R.string.checking, Toast.LENGTH_SHORT).show()
        finish()
    }
}
