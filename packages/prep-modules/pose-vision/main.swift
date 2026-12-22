import Foundation
import AVFoundation
import Vision
import CoreImage

// stdin: {"video": path, "times": [seconds], "crop": [x, y, w, h]?}   stdout: a JSON array, one object per time.
struct Request: Decodable { let video: String; let times: [Double]; let crop: [Double]? }

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}
guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile()) else { fail("pose-vision: stdin is {\"video\": path, \"times\": [seconds], \"crop\": [x, y, w, h]?}") }

let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: request.video)))
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero
generator.appliesPreferredTrackTransform = true

let joints: [(String, VNHumanBodyPoseObservation.JointName)] = [
  ("nose", .nose), ("leftEye", .leftEye), ("rightEye", .rightEye), ("neck", .neck),
  ("leftShoulder", .leftShoulder), ("rightShoulder", .rightShoulder), ("leftElbow", .leftElbow), ("rightElbow", .rightElbow),
  ("leftWrist", .leftWrist), ("rightWrist", .rightWrist), ("root", .root)]

func r(_ v: Double, _ d: Double = 10) -> Double { (v * d).rounded() / d }

/// An eye's height over its width, from its contour.
func openness(_ region: VNFaceLandmarkRegion2D?, _ size: CGSize) -> Double? {
  guard let p = region?.pointsInImage(imageSize: size), p.count >= 4 else { return nil }
  let xs = p.map { Double($0.x) }, ys = p.map { Double($0.y) }
  let w = xs.max()! - xs.min()!
  return w > 0 ? (ys.max()! - ys.min()!) / w : nil
}

let ctx = CIContext()
var out: [[String: Any]] = []
for t in request.times {
  var item: [String: Any] = ["t": t]
  guard let whole = try? generator.copyCGImage(at: CMTime(seconds: t, preferredTimescale: 600), actualTime: nil) else {
    item["error"] = "the frame at \(t) s would not decode"
    out.append(item)
    continue
  }
  let W = Double(whole.width), H = Double(whole.height)
  item["W"] = W
  item["H"] = H
  // The crop the reader stays inside, in the whole frame's pixels.
  var origin = CGPoint.zero
  var img = whole
  if let c = request.crop, c.count == 4 {
    let box = CGRect(x: c[0], y: c[1], width: c[2], height: c[3]).intersection(CGRect(x: 0, y: 0, width: W, height: H))
    if let cut = whole.cropping(to: box) { img = cut; origin = box.origin }
  }
  let iw = Double(img.width), ih = Double(img.height)
  let pose = VNDetectHumanBodyPoseRequest()
  try? VNImageRequestHandler(cgImage: img, options: [:]).perform([pose])
  // The biggest person: the one whose confident joints cover the most picture.
  var best: [String: Double]? = nil
  var bestSize = -1.0
  var found: [String: [Double]] = [:]
  for o in pose.results ?? [] {
    guard let pts = try? o.recognizedPoints(.all) else { continue }
    let good = pts.values.filter { $0.confidence > 0.1 }
    if good.isEmpty { continue }
    let xs = good.map { Double($0.location.x) }, ys = good.map { Double($0.location.y) }
    let size = (xs.max()! - xs.min()!) * (ys.max()! - ys.min()!)
    if size <= bestSize { continue }
    bestSize = size
    found = [:]
    for (name, j) in joints { if let p = pts[j], p.confidence > 0 { found[name] = [r(Double(p.location.x) * iw + Double(origin.x)), r((1 - Double(p.location.y)) * ih + Double(origin.y)), r(Double(p.confidence), 100)] } }
    best = [:]
  }
  var head: CGRect? = nil
  if best != nil {
    item["pose"] = found
    if let n = found["nose"], let k = found["neck"] {
      let s = max(55, hypot(k[0] - n[0], k[1] - n[1]) * 1.25)
      head = CGRect(x: n[0] - s, y: n[1] - s, width: 2 * s, height: 2 * s).intersection(CGRect(x: 0, y: 0, width: W, height: H))
    }
  }
  // The face, on the head upscaled: a face in a wide frame is a hundred pixels or so, too small for landmarks.
  if let h = head, let cut = whole.cropping(to: h) {
    var face = cut
    var scale = 1.0
    let longest = Double(max(cut.width, cut.height))
    if longest < 800 {
      let ci = CIImage(cgImage: cut).transformed(by: CGAffineTransform(scaleX: 800 / longest, y: 800 / longest))
      if let up = ctx.createCGImage(ci, from: ci.extent) { face = up; scale = 800 / longest }
    }
    let size = CGSize(width: face.width, height: face.height)
    let landmarks = VNDetectFaceLandmarksRequest()
    let quality = VNDetectFaceCaptureQualityRequest()
    try? VNImageRequestHandler(cgImage: face, options: [:]).perform([landmarks, quality])
    if let f = (landmarks.results ?? []).max(by: { $0.boundingBox.width < $1.boundingBox.width }) {
      let b = f.boundingBox
      item["face"] = [r(Double(b.minX) * size.width / scale + h.origin.x), r((1 - Double(b.maxY)) * size.height / scale + h.origin.y), r(Double(b.width) * size.width / scale), r(Double(b.height) * size.height / scale)]
      let eyes = [openness(f.landmarks?.leftEye, size), openness(f.landmarks?.rightEye, size)].compactMap { $0 }
      if !eyes.isEmpty { item["open"] = r(eyes.reduce(0, +) / Double(eyes.count), 1000) }
    }
    if let q = (quality.results ?? []).max(by: { $0.boundingBox.width < $1.boundingBox.width }), let v = q.faceCaptureQuality { item["quality"] = r(Double(v), 1000) }
  }
  out.append(item)
}
print(String(data: try! JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), encoding: .utf8)!)
