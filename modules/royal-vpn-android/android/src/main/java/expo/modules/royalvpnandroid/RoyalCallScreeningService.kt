package expo.modules.royalvpnandroid

import android.os.Build
import android.telecom.Call
import android.telecom.CallScreeningService

/** Android asks this service about an incoming call before the phone rings (once the user has chosen us). */
class RoyalCallScreeningService : CallScreeningService() {
  override fun onScreenCall(callDetails: Call.Details) {
    val response = CallResponse.Builder()
    val incoming = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || callDetails.callDirection == Call.Details.DIRECTION_INCOMING
    if (incoming) {
      // A call must never be lost because of an error here: when in doubt, let it ring.
      try {
        val number = callDetails.handle?.schemeSpecificPart.orEmpty()
        val reason = CallBlocker.reasonToBlock(applicationContext, number)
        if (reason != null) {
          // Rejected calls stay in the phone's call history.
          response.setDisallowCall(true).setRejectCall(true).setSkipNotification(true)
          CallBlocker.record(applicationContext, number, reason)
        }
      } catch (e: Exception) {
        // Let it ring.
      }
    }
    respondToCall(callDetails, response.build())
  }
}
