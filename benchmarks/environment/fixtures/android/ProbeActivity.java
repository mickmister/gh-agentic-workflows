package benchmark;

// SDK/JDK compile probe only. Not an APK, Gradle, emulator or Alohak acceptance.
public final class ProbeActivity extends android.app.Activity {
  public String readiness() { return "android-sdk-ready"; }
}
