package com.speaklord.app

import com.ryanheise.audioservice.AudioServiceActivity

// AudioServiceActivity shares the Flutter engine with the background audio service,
// so playback keeps running (and the lock-screen controls keep working) when the UI is gone.
class MainActivity : AudioServiceActivity()
