import AVFoundation
import Foundation
import SoundAnalysis

// The analyzer of the audio-events.soundanalysis prep module. Reads a PrepRequest (JSON) on stdin, scores the
// recording with Apple's built-in sound classifier, and writes the curve body to outputs["audio-events"]: one byte
// per label per frame (confidence 0...1 as 0...255), channel-major (all of the first label's frames, then the
// second's, ...). A frame is one window of the classifier (its hop as measured from the windows' centres, which is
// windowSeconds × (1 − overlap) as asked unless the classifier rounds it, the first frame centred on the first window)
// unless the params ask for a `hop`, which holds the windows onto that grid.
// The done line says the curve's hop, start and frames. Answers on stdout in the prep contract's JSON lines. `audio-events list` prints the classifier's labels.

func say(_ line: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func finish(_ line: [String: Any], _ code: Int32) -> Never {
  say(line)
  exit(code)
}

func fail(_ message: String) -> Never { finish(["failed": ["message": message]], 1) }

if CommandLine.arguments.count > 1, CommandLine.arguments[1] == "list" {
  let request = try SNClassifySoundRequest(classifierIdentifier: .version1)
  print(request.knownClassifications.sorted().joined(separator: "\n"))
  exit(0)
}

guard let request = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any],
  let recording = request["recording"] as? [String: Any], let real = recording["real"] as? String,
  let params = request["params"] as? [String: Any], let labels = params["labels"] as? [String],
  let outputs = request["outputs"] as? [String: String], let output = outputs["audio-events"]
else { fail("The request is not a PrepRequest with a recording, labels and an audio-events output.") }
let windowSeconds = (params["windowSeconds"] as? NSNumber)?.doubleValue ?? 1
let overlap = (params["overlap"] as? NSNumber)?.doubleValue ?? 0.5
let nativeHop = windowSeconds * (1 - overlap)
/// Set when the params ask for a grid of their own; otherwise the curve has the classifier's own hop.
let askedHop = (params["hop"] as? NSNumber)?.doubleValue
let tools = request["tools"] as? [String: Any]
let scratch = request["scratch"] as? String

// A recording with no sound is skipped, not failed.
let source = URL(fileURLWithPath: real)
let asset = AVURLAsset(url: source)
let sound = (try? await asset.loadTracks(withMediaType: .audio)) ?? []
if sound.isEmpty { finish(["skipped": ["reason": "The recording has no sound track."]], 0) }

let classifier: SNClassifySoundRequest
do { classifier = try SNClassifySoundRequest(classifierIdentifier: .version1) } catch { fail("Apple's sound classifier can't be made: \(error)") }
let unknown = labels.filter { !classifier.knownClassifications.contains($0) }
if !unknown.isEmpty { fail("The classifier has no label \(unknown.map { "\"\($0)\"" }.joined(separator: ", ")); `audio-events list` prints the ones it has.") }

switch classifier.windowDurationConstraint {
case .enumeratedDurations(let durations):
  let allowed = durations.map { $0.seconds }
  if !allowed.contains(where: { abs($0 - windowSeconds) < 0.001 }) { fail("The classifier hears windows of \(allowed.map { String($0) }.joined(separator: " or ")) s, not \(windowSeconds) s.") }
case .durationRange(let range):
  let low = range.start.seconds
  let high = range.end.seconds
  if windowSeconds < low - 0.001 || windowSeconds > high + 0.001 { fail("The classifier hears windows of \(low) to \(high) s, not \(windowSeconds) s.") }
@unknown default: break
}
classifier.windowDuration = CMTime(seconds: windowSeconds, preferredTimescale: 48000)
classifier.overlapFactor = overlap

/// The file the classifier reads: the recording when AVFoundation opens it as audio, else its sound decoded to a WAV in scratch.
func readable() -> (URL, AVAudioFile) {
  if let file = try? AVAudioFile(forReading: source) { return (source, file) }
  guard let scratch else { fail("The recording isn't one AVFoundation reads as audio, and the request has no scratch to decode it to.") }
  let wav = URL(fileURLWithPath: scratch).appendingPathComponent("sound.wav")
  let ffmpeg = Process()
  guard let ffmpegPath = tools?["ffmpeg"] as? String else { fail("The request names no ffmpeg (tools.ffmpeg); the prep runner gives it.") }
  ffmpeg.executableURL = URL(fileURLWithPath: ffmpegPath)
  ffmpeg.arguments = ["-nostdin", "-v", "error", "-y", "-i", real, "-vn", "-ac", "1", "-ar", "16000", wav.path]
  do { try ffmpeg.run() } catch { fail("ffmpeg can't start to decode the sound: \(error)") }
  ffmpeg.waitUntilExit()
  guard ffmpeg.terminationStatus == 0, let file = try? AVAudioFile(forReading: wav) else { fail("The sound can't be decoded: ffmpeg ended with code \(ffmpeg.terminationStatus).") }
  return (wav, file)
}
let (url, file) = readable()
let seconds = Double(file.length) / file.processingFormat.sampleRate

final class Collector: NSObject, SNResultsObserving {
  let labels: [String]
  let seconds: Double
  /// One window's confidence per label, in order, and the window's centre in seconds.
  var windows: [(centre: Double, scores: [Double])] = []
  var reported = -1
  init(_ labels: [String], _ seconds: Double) {
    self.labels = labels
    self.seconds = seconds
  }
  func request(_ request: SNRequest, didProduce result: SNResult) {
    guard let result = result as? SNClassificationResult else { return }
    let start = result.timeRange.start.seconds
    let centre = start + result.timeRange.duration.seconds / 2
    windows.append((centre, labels.map { result.classification(forIdentifier: $0)?.confidence ?? 0 }))
    let percent = Int(min(99, (start + result.timeRange.duration.seconds) / max(seconds, 0.001) * 100))
    if percent > reported {
      reported = percent
      say(["progress": ["phase": "listening", "fraction": Double(percent) / 100]])
    }
  }
  func request(_ request: SNRequest, didFailWithError error: Error) { fail("The classifier failed: \(error)") }
  func requestDidComplete(_ request: SNRequest) {}
}

let collector = Collector(labels, seconds)
do {
  let analyzer = try SNAudioFileAnalyzer(url: url)
  try analyzer.add(classifier, withObserver: collector)
  analyzer.analyze()
} catch { fail("The sound can't be analysed: \(error)") }

let windows = collector.windows
if windows.isEmpty { fail("The classifier scored no window: the sound is shorter than \(windowSeconds) s.") }

// The native curve: a frame per window, as long as the windows were apart (`step`, measured from their centres, not
// what was asked: the classifier may round it), the first one centred on the first window, so frame i is window i.
// With a `hop` asked for, frame i covers [i·hop, (i+1)·hop) and takes the window whose centre is nearest its own.
let step = windows.count > 1 ? (windows[windows.count - 1].centre - windows[0].centre) / Double(windows.count - 1) : nativeHop
let hop = askedHop ?? step
let start = askedHop == nil ? max(0, windows[0].centre - step / 2) : 0
let frames = askedHop == nil ? windows.count : max(1, Int((seconds / hop).rounded(.up)))
var body = [UInt8](repeating: 0, count: frames * labels.count)
for i in 0..<frames {
  let k: Int
  if askedHop == nil { k = i } else {
    let t = (Double(i) + 0.5) * hop
    k = min(windows.count - 1, max(0, Int(((t - windows[0].centre) / step).rounded())))
  }
  for (c, score) in windows[k].scores.enumerated() { body[c * frames + i] = UInt8(max(0, min(255, (score * 255).rounded()))) }
}
do { try Data(body).write(to: URL(fileURLWithPath: output)) } catch { fail("The curve can't be written to \(output): \(error)") }
func round3(_ x: Double) -> Double { (x * 1000).rounded() / 1000 }
say(["done": ["labels": ["audio-events": labels], "tracks": ["audio-events": ["hop": hop, "start": start, "frames": frames]], "notes": ["\(windows.count) windows of \(windowSeconds) s every \(round3(step)) s as \(frames) frames of \(round3(hop)) s from \(round3(start)) s."]]])
