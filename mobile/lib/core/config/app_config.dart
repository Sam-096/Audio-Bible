/// Build-time configuration. Override with `--dart-define`, e.g.
/// `flutter run --dart-define=API_BASE_URL=http://192.168.1.20:8000`.
abstract final class AppConfig {
  /// Default targets the Android emulator's alias for the host machine.
  static const String apiBaseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:8000',
  );
  static const String apiPrefix = '/api/v1';
  static const String defaultVoiceId = String.fromEnvironment(
    'VOICE_ID',
    defaultValue: 'te-espeak',
  );

  /// Offline audio cache budget before least-recently-used files are evicted.
  static const int audioCacheMaxBytes = 512 * 1024 * 1024;

  /// How long to wait for the server to synthesise a chapter before giving up.
  static const Duration audioPrepareTimeout = Duration(minutes: 3);

  static const List<double> playbackSpeeds = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
}
