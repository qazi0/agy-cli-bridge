import Foundation
import Speech

func finish(_ outPath: String, _ payload: String) -> Never {
    try? payload.write(toFile: outPath, atomically: true, encoding: .utf8)
    exit(0)
}

guard CommandLine.arguments.count > 2 else {
    exit(2)
}

let audioPath = CommandLine.arguments[1]
let outPath = CommandLine.arguments[2]

// Safety timeout on background queue
DispatchQueue.global().asyncAfter(deadline: .now() + 25) {
    finish(outPath, "ERROR:Speech recognition timed out.")
}

SFSpeechRecognizer.requestAuthorization { status in
    guard status == .authorized else {
        finish(outPath, "ERROR:Speech recognition not authorized. Enable AgyVoiceHelper in System Settings -> Privacy & Security -> Speech Recognition.")
    }

    let audioURL = URL(fileURLWithPath: audioPath)
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
        finish(outPath, "ERROR:macOS Speech Recognizer is currently unavailable.")
    }

    let request = SFSpeechURLRecognitionRequest(url: audioURL)
    request.shouldReportPartialResults = false
    if #available(macOS 10.15, *), recognizer.supportsOnDeviceRecognition {
        request.requiresOnDeviceRecognition = true
    }

    recognizer.recognitionTask(with: request) { result, error in
        if let res = result, res.isFinal {
            finish(outPath, "OK:" + res.bestTranscription.formattedString)
        } else if let err = error {
            finish(outPath, "ERROR:" + err.localizedDescription)
        }
    }
}

RunLoop.main.run()
