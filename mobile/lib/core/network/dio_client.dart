import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import '../config/app_config.dart';
import '../error/app_exception.dart';

/// Dio instance for the Speak Lord JSON API.
Dio buildApiDio() {
  final dio = Dio(
    BaseOptions(
      baseUrl: '${AppConfig.apiBaseUrl}${AppConfig.apiPrefix}',
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 20),
      headers: {'Accept': 'application/json'},
      responseType: ResponseType.json,
    ),
  );
  dio.interceptors.add(RetryInterceptor(dio));
  if (kDebugMode) {
    dio.interceptors.add(LogInterceptor(requestHeader: false, responseHeader: false));
  }
  return dio;
}

/// Dio instance for downloading audio files from presigned (absolute) URLs.
Dio buildDownloadDio() => Dio(
      BaseOptions(
        connectTimeout: const Duration(seconds: 15),
        receiveTimeout: const Duration(minutes: 2),
      ),
    );

/// Retries idempotent GETs on transient network failures with exponential backoff.
class RetryInterceptor extends Interceptor {
  RetryInterceptor(this._dio, {this.maxRetries = 2});

  final Dio _dio;
  final int maxRetries;

  static const _transient = {
    DioExceptionType.connectionTimeout,
    DioExceptionType.receiveTimeout,
    DioExceptionType.connectionError,
  };

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final options = err.requestOptions;
    final attempt = (options.extra['retry_attempt'] as int?) ?? 0;
    final retryable = options.method == 'GET' &&
        (_transient.contains(err.type) || (err.response?.statusCode ?? 0) >= 502);
    if (!retryable || attempt >= maxRetries) {
      return handler.next(err);
    }
    await Future<void>.delayed(Duration(milliseconds: 400 * (1 << attempt)));
    options.extra['retry_attempt'] = attempt + 1;
    try {
      handler.resolve(await _dio.fetch<dynamic>(options));
    } on DioException catch (e) {
      handler.next(e);
    }
  }
}

/// Thin wrapper that converts transport errors into [AppException]s.
class ApiClient {
  ApiClient(this._dio);
  final Dio _dio;

  Future<T> getJson<T>(String path, {Map<String, dynamic>? query}) async {
    try {
      final res = await _dio.get<T>(path, queryParameters: query);
      final data = res.data;
      if (data == null) throw const ServerException('Empty response from server.');
      return data;
    } on DioException catch (e) {
      throw mapDioException(e);
    }
  }
}
