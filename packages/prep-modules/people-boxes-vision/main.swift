import AVFoundation
import Foundation
import Vision

// The detector of the people-boxes.vision prep module. Reads a PrepRequest (JSON) on stdin, reads the recording's picture
// in order (a sequential decode, dropping the frames between samples), has Apple's Vision find the people in each sample,
// and writes the detections to outputs["detections"] as JSON lines: a header
//   {"detector":"vision","width":W,"height":H,"fps":F,"sampleFps":S,"seconds":N,"frames":N}
// and then one line per sample, {"t":seconds,"frame":n,"boxes":[[x,y,w,h,confidence],...]}, boxes in pixels of the upright
// picture, origin top left. A sample nobody is in is a line with no boxes. Answers on stdout in the prep contract's JSON lines.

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

guard let request = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any],
  let recording = request["recording"] as? [String: Any], let real = recording["real"] as? String,
  let params = request["params"] as? [String: Any],
  let outputs = request["outputs"] as? [String: String], let output = outputs["detections"]
else { fail("The request is not a PrepRequest with a recording and a detections output.") }
let sampleFps = (params["sampleFps"] as? NSNumber)?.doubleValue ?? 5
let startAt = (params["start"] as? NSNumber)?.doubleValue ?? 0
let span = (params["seconds"] as? NSNumber)?.doubleValue ?? 0

let asset = AVURLAsset(url: URL(fileURLWithPath: real))
guard let track = (try? await asset.loadTracks(withMediaType: .video))?.first else { finish(["skipped": ["reason": "The recording has no picture."]], 0) }
let nominal = (try? await track.load(.nominalFrameRate)) ?? 0
let fps = nominal > 0 ? Double(nominal) : 30
let natural = (try? await track.load(.naturalSize)) ?? .zero
let turn = (try? await track.load(.preferredTransform)) ?? .identity
let length = ((try? await asset.load(.duration)) ?? .zero).seconds
if natural.width <= 0 || natural.height <= 0 || !(length > 0) { fail("The recording's picture has no size or no length.") }

// A phone clip is stored sideways and carries the turn: Vision is told which way is up, and the boxes are in the upright picture.
let orientation: CGImagePropertyOrientation
let upright: CGSize
switch (turn.a, turn.b, turn.c, turn.d) {
case (0, 1, -1, 0): (orientation, upright) = (.right, CGSize(width: natural.height, height: natural.width))
case (0, -1, 1, 0): (orientation, upright) = (.left, CGSize(width: natural.height, height: natural.width))
case (-1, 0, 0, -1): (orientation, upright) = (.down, natural)
default: (orientation, upright) = (.up, natural)
}
let width = Double(upright.width)
let height = Double(upright.height)

let until = span > 0 ? min(length, startAt + span) : length
if startAt >= until { fail("The recording is \(length) s long and the module was asked to start at \(startAt) s.") }

guard FileManager.default.createFile(atPath: output, contents: nil), let out = FileHandle(forWritingAtPath: output) else { fail("The detections can't be written to \(output).") }
func write(_ line: String) {
  out.write((line + "\n").data(using: .utf8)!)
}
/// A number with at most `places` decimals and no float noise (0.658, not 0.65800000000000003).
func num(_ x: Double, _ places: Int) -> String {
  var text = String(format: "%.\(places)f", x)
  if text.contains(".") { while text.hasSuffix("0") { text.removeLast() }; if text.hasSuffix(".") { text.removeLast() } }
  return text == "-0" ? "0" : text
}
let frameCount = Int((length * fps).rounded())
write("{\"detector\":\"vision\",\"width\":\(num(width, 1)),\"height\":\(num(height, 1)),\"fps\":\(num(fps, 3)),\"sampleFps\":\(num(sampleFps, 3)),\"seconds\":\(num(until - startAt, 3)),\"frames\":\(frameCount)}")

let reader: AVAssetReader
do { reader = try AVAssetReader(asset: asset) } catch { fail("The recording can't be read: \(error)") }
reader.timeRange = CMTimeRange(start: CMTime(seconds: startAt, preferredTimescale: 600), duration: CMTime(seconds: until - startAt, preferredTimescale: 600))
// The decoder's own pixel format, so the pictures are not converted on the way to Vision.
let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
frames.alwaysCopiesSampleData = false
reader.add(frames)
guard reader.startReading() else { fail("The recording can't be read: \(reader.error.map { "\($0)" } ?? "unknown")") }

let step = 1 / sampleFps
var next = startAt
var samples = 0
var reported = -1
while let buffer = frames.copyNextSampleBuffer() {
  let t = CMSampleBufferGetPresentationTimeStamp(buffer).seconds
  if t < next - 1e-6 { continue }
  // The next sample is the first frame at or after the next tick, however many frames a slow one used up.
  while next <= t + 1e-6 { next += step }
  guard let pixels = CMSampleBufferGetImageBuffer(buffer) else { continue }
  let detect = VNDetectHumanRectanglesRequest()
  detect.revision = VNDetectHumanRectanglesRequestRevision2
  detect.upperBodyOnly = false
  do { try VNImageRequestHandler(cvPixelBuffer: pixels, orientation: orientation, options: [:]).perform([detect]) } catch { fail("Vision can't look at the frame at \(t) s: \(error)") }
  let boxes = (detect.results ?? []).map { o -> String in
    let b = o.boundingBox
    return "[\(num(b.minX * width, 1)),\(num((1 - b.maxY) * height, 1)),\(num(b.width * width, 1)),\(num(b.height * height, 1)),\(num(Double(o.confidence), 3))]"
  }
  write("{\"t\":\(num(t, 3)),\"frame\":\(Int((t * fps).rounded())),\"boxes\":[\(boxes.joined(separator: ","))]}")
  samples += 1
  let percent = Int(min(99, (t - startAt) / max(until - startAt, 0.001) * 100))
  if percent > reported {
    reported = percent
    say(["progress": ["phase": "looking", "fraction": Double(percent) / 100]])
  }
}
if reader.status == .failed { fail("The recording stopped reading: \(reader.error.map { "\($0)" } ?? "unknown")") }
try? out.close()
if samples == 0 { fail("No picture was read between \(startAt) s and \(until) s.") }
say(["done": ["notes": ["\(samples) samples at \(sampleFps) a second over \(num(until - startAt, 1)) s of a \(Int(width))x\(Int(height)) picture at \(num(fps, 3)) fps."]]])
