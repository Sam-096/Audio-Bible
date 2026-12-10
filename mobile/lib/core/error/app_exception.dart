import 'package:dio/dio.dart';

/// Every error surfaced to the UI is an [AppException] with a user-presentable [message].
sealed class AppException implements Exception {
  const AppException(this.message);
  final String message;

  @override
  String toString() => message;
}

class NetworkException extends AppException {
  const NetworkException([
    super.message = 'No connection to the server. Check your internet and try again.',
  ]);
}

class ServerException extends AppException {
  const ServerException(super.message, {this.statusCode, this.code});
  final int? statusCode;
  final String? code;
}

class NotFoundException extends AppException {
  const NotFoundException([super.message = 'This content is not available yet.']);
}

class AudioNotReadyException extends AppException {
  const AudioNotReadyException([
    super.message = 'Audio is still being generated. Please try again in a minute.',
  ]);
}

class CacheException extends AppException {
  const CacheException(super.message);
}

/// Maps transport/HTTP failures (including the API's `{"error": {...}}` envelope).
AppException mapDioException(DioException e) {
  switch (e.type) {
    case DioExceptionType.connectionTimeout:
    case DioExceptionType.sendTimeout:
    case DioExceptionType.receiveTimeout:
    case DioExceptionType.connectionError:
      return const NetworkException();
    case DioExceptionType.cancel:
      return const NetworkException('Request cancelled.');
    case DioExceptionType.badCertificate:
      return const NetworkException('Secure connection failed.');
    // badResponse, unknown, and any types added by future Dio versions.
    default:
      final status = e.response?.statusCode;
      final data = e.response?.data;
      String? code;
      String? message;
      if (data is Map && data['error'] is Map) {
        final err = data['error'] as Map;
        code = err['code'] as String?;
        message = err['message'] as String?;
      }
      if (status == 404) return NotFoundException(message ?? 'Not found.');
      if (status == null) return const NetworkException();
      return ServerException(
        message ?? 'Server error ($status).',
        statusCode: status,
        code: code,
      );
  }
}
