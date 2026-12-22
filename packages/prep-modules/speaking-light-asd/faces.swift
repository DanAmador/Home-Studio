import AVFoundation
import Foundation
import Vision

// The face reader of the speaking.light-asd prep module. Reads one JSON request on stdin,
//   {"video": path, "samples": [{"t": seconds, "people": {"P1": [x, y, w, h], ...}}, ...]}
// samples sorted by t, boxes in pixels of the upright picture (origin top left), and reads the picture in order (a sequential
// decode, dropping the frames between samples). In each sample, Apple's Vision looks for each person's face in the top of
// their box (a face 40 px wide in a wide picture is found when it is looked at up close), and writes one line per sample,
//   {"t": seconds, "faces": {"P1": [x, y, w, h, mouth], ...}}
// in the same pixels, `mouth` the inner lips' height over the face's (left out when the lips weren't found). A person whose
// face isn't found is left out of that line. Answers {"progress": ...} lines on stderr and exits non-zero on failure.

func fail(_ message: String) -> Never {
  FileHandle.standardError.write("faces: \(message)\n".data(using: .utf8)!)
  exit(1)
}

struct Sample { let t: Double; let people: [(String, CGRect)] }

guard let request = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any],
  let video = request["video"] as? String, let rawSamples = request["samples"] as? [[String: Any]]
else { fail("The request is not {video, samples}.") }
let samples: [Sample] = rawSamples.compactMap { s in
  guard let t = (s["t"] as? NSNumber)?.doubleValue, let people = s["people"] as? [String: [NSNumber]] else { return nil }
  return Sample(t: t, people: people.compactMap { k, v in v.count >= 4 ? (k, CGRect(x: v[0].doubleValue, y: v[1].doubleValue, width: v[2].doubleValue, height: v[3].doubleValue)) : nil }.sorted { $0.0 < $1.0 })
}.sorted { $0.t < $1.t }
if samples.isEmpty { fail("No samples.") }

let asset = AVURLAsset(url: URL(fileURLWithPath: video))
guard let track = (try? await asset.loadTracks(withMediaType: .video))?.first else { fail("The recording has no picture.") }
let natural = (try? await track.load(.naturalSize)) ?? .zero
let turn = (try? await track.load(.preferredTransform)) ?? .identity
// A phone clip is stored sideways and carries the turn: Vision is told which way is up.
let orientation: CGImagePropertyOrientation
let upright: CGSize
switch (turn.a, turn.b, turn.c, turn.d) {
case (0, 1, -1, 0): (orientation, upright) = (.right, CGSize(width: natural.height, height: natural.width))
case (0, -1, 1, 0): (orientation, upright) = (.left, CGSize(width: natural.height, height: natural.width))
case (-1, 0, 0, -1): (orientation, upright) = (.down, natural)
default: (orientation, upright) = (.up, natural)
}
let W = Double(upright.width), H = Double(upright.height)
if !(W > 0 && H > 0) { fail("The picture has no size.") }

let reader: AVAssetReader
do { reader = try AVAssetReader(asset: asset) } catch { fail("The recording can't be read: \(error)") }
let first = samples.first!.t, last = samples.last!.t
reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, first - 0.1), preferredTimescale: 600), duration: CMTime(seconds: last - first + 0.5, preferredTimescale: 600))
let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
frames.alwaysCopiesSampleData = false
reader.add(frames)
guard reader.startReading() else { fail("The recording can't be read: \(reader.error.map { "\($0)" } ?? "unknown")") }

func num(_ x: Double) -> String { String(format: "%.1f", x) }
let out = FileHandle.standardOutput
var i = 0
var reported = -1
while i < samples.count, let buffer = frames.copyNextSampleBuffer() {
  let t = CMSampleBufferGetPresentationTimeStamp(buffer).seconds
  if t < samples[i].t - 0.02 { continue }
  guard let pixels = CMSampleBufferGetImageBuffer(buffer) else { continue }
  // Every sample this frame is the first at or after (a slow frame can use up several).
  while i < samples.count && samples[i].t <= t + 0.02 {
    let sample = samples[i]
    i += 1
    autoreleasepool {
      let handler = VNImageRequestHandler(cvPixelBuffer: pixels, orientation: orientation, options: [:])
      var found: [String] = []
      for (name, box) in sample.people {
        // The top of the box, a little wider than it: where a standing person's head is. Vision's frame is 0..1, origin bottom left.
        let h = min(box.height, box.width * 1.5) * 0.6
        let roi = CGRect(x: (box.minX - box.width * 0.15) / W, y: 1 - (box.minY + h) / H, width: box.width * 1.3 / W, height: (h + box.height * 0.05) / H)
          .intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        if roi.isEmpty { continue }
        let faces = VNDetectFaceLandmarksRequest()
        faces.regionOfInterest = roi
        do { try handler.perform([faces]) } catch { continue }
        // The face nearest the middle of the box across: a neighbour's face at the side is theirs.
        let mid = (box.midX) / W
        let best = (faces.results ?? []).filter { $0.boundingBox.width * W >= box.width * 0.12 }.min { abs($0.boundingBox.midX - mid) < abs($1.boundingBox.midX - mid) }
        guard let f = best else { continue }
        let b = f.boundingBox
        var item = "\"\(name)\":[\(num(b.minX * W)),\(num((1 - b.maxY) * H)),\(num(b.width * W)),\(num(b.height * H))"
        if let lips = f.landmarks?.innerLips, lips.pointCount > 2 {
          let ys = lips.normalizedPoints.map { Double($0.y) }
          item += String(format: ",%.4f", ys.max()! - ys.min()!)
        }
        found.append(item + "]")
      }
      out.write("{\"t\":\(String(format: "%.3f", sample.t)),\"faces\":{\(found.joined(separator: ","))}}\n".data(using: .utf8)!)
    }
  }
  let percent = Int(Double(i) / Double(samples.count) * 100)
  if percent / 5 > reported {
    reported = percent / 5
    FileHandle.standardError.write("{\"progress\":{\"phase\":\"faces\",\"fraction\":\(Double(percent) / 100)}}\n".data(using: .utf8)!)
  }
}
if reader.status == .failed { fail("The recording stopped reading: \(reader.error.map { "\($0)" } ?? "unknown")") }
