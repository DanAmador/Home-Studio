import AVFoundation
import CoreImage
import CoreVideo
import Foundation
import Vision

// The cut-out.person-vision prep module's native tool (ticket 805):
// Reads a PrepRequest (JSON) on stdin, decodes the requested stretch sequentially with AVAssetReader,
// runs Apple Vision's VNGeneratePersonSegmentationRequest (default: .accurate) on each frame,
// combines straight RGB with Vision's 8-bit alpha matte, and pipes BGRA frames to ffmpeg (libvpx-vp9, yuva420p)
// to write a WebM with a see-through background to outputs["cut-out"].

func say(_ line: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]) else { return }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func finish(_ line: [String: Any], _ code: Int32) -> Never {
  say(line)
  exit(code)
}

func fail(_ message: String) -> Never {
  finish(["failed": ["message": message]], 1)
}

func num(_ x: Double, _ places: Int) -> String {
  var text = String(format: "%.\(places)f", x)
  if text.contains(".") {
    while text.hasSuffix("0") { text.removeLast() }
    if text.hasSuffix(".") { text.removeLast() }
  }
  return text == "-0" ? "0" : text
}

guard let request = try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any],
  let outputs = request["outputs"] as? [String: String],
  let outputPath = outputs["cut-out"]
else {
  fail("The request is not a PrepRequest with a recording input and a cut-out output.")
}

let inputs = request["inputs"] as? [String: Any]
let inputRec = inputs?["recording"] as? [String: Any]
let recording = request["recording"] as? [String: Any]
guard let inputPath = (inputRec?["file"] as? String) ?? (recording?["real"] as? String) else {
  fail("The request has no recording file.")
}

let params = (request["params"] as? [String: Any]) ?? [:]
let tools = (request["tools"] as? [String: Any]) ?? [:]
let ffmpegBin = (tools["ffmpeg"] as? String) ?? "ffmpeg"

let fromParam = (params["from"] as? NSNumber)?.doubleValue ?? 0
let toParam = (params["to"] as? NSNumber)?.doubleValue
let qualityName = (params["quality"] as? String) ?? "accurate"
let crf = (params["crf"] as? NSNumber)?.intValue ?? 28

let qualityLevel: VNGeneratePersonSegmentationRequest.QualityLevel
switch qualityName {
case "accurate": qualityLevel = .accurate
case "balanced": qualityLevel = .balanced
case "fast": qualityLevel = .fast
default: fail("Unknown quality level '\(qualityName)'. Expected accurate, balanced, or fast.")
}

if fromParam < 0 {
  fail("Invalid stretch: 'from' (\(fromParam) s) cannot be negative.")
}
if let to = toParam, to <= fromParam {
  fail("Invalid stretch: 'to' (\(to) s) must be greater than 'from' (\(fromParam) s).")
}

let asset = AVURLAsset(url: URL(fileURLWithPath: inputPath))
guard let track = (try? await asset.loadTracks(withMediaType: .video))?.first else {
  finish(["skipped": ["reason": "The recording has no picture."]], 0)
}

let nominal = (try? await track.load(.nominalFrameRate)) ?? 0
let fps = nominal > 0 ? Double(nominal) : 30.0
let natural = (try? await track.load(.naturalSize)) ?? .zero
let turn = (try? await track.load(.preferredTransform)) ?? .identity
let length = ((try? await asset.load(.duration)) ?? .zero).seconds
if natural.width <= 0 || natural.height <= 0 || !(length > 0) {
  fail("The recording's picture has no size or no length.")
}

let orientation: CGImagePropertyOrientation
let upright: CGSize
switch (turn.a, turn.b, turn.c, turn.d) {
case (0, 1, -1, 0): (orientation, upright) = (.right, CGSize(width: natural.height, height: natural.width))
case (0, -1, 1, 0): (orientation, upright) = (.left, CGSize(width: natural.height, height: natural.width))
case (-1, 0, 0, -1): (orientation, upright) = (.down, natural)
default: (orientation, upright) = (.up, natural)
}

let width = Int(upright.width.rounded())
let height = Int(upright.height.rounded())
if width <= 0 || height <= 0 {
  fail("The recording's picture has invalid dimensions (\(width)x\(height)).")
}

if fromParam >= length {
  fail("Invalid stretch: 'from' (\(num(fromParam, 2)) s) is past the end of the recording (\(num(length, 2)) s).")
}
let until = toParam.map { min(length, $0) } ?? length
let span = max(0, until - fromParam)
if span <= 0 {
  fail("Invalid stretch: requested duration is zero.")
}

// Ensure parent directory exists for outputPath.
let outDir = URL(fileURLWithPath: outputPath).deletingLastPathComponent()
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

let reader: AVAssetReader
do {
  reader = try AVAssetReader(asset: asset)
} catch {
  fail("The recording can't be read: \(error)")
}
reader.timeRange = CMTimeRange(
  start: CMTime(seconds: fromParam, preferredTimescale: 600),
  duration: CMTime(seconds: span, preferredTimescale: 600)
)
let trackOutput = AVAssetReaderTrackOutput(
  track: track,
  outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
)
trackOutput.alwaysCopiesSampleData = false
reader.add(trackOutput)
guard reader.startReading() else {
  fail("The recording can't be read: \(reader.error.map { "\($0)" } ?? "unknown")")
}

// Spawn ffmpeg to encode straight BGRA frames into a VP9 WebM with alpha (yuva420p).
let ffmpeg = Process()
var ffmpegArgs: [String] = []
if ffmpegBin.contains("/") {
  ffmpeg.executableURL = URL(fileURLWithPath: ffmpegBin)
} else {
  ffmpeg.executableURL = URL(fileURLWithPath: "/usr/bin/env")
  ffmpegArgs.append(ffmpegBin)
}
ffmpegArgs.append(contentsOf: [
  "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
  "-f", "rawvideo",
  "-pix_fmt", "bgra",
  "-s", "\(width)x\(height)",
  "-r", num(fps, 6),
  "-i", "pipe:0",
  "-an", "-sn", "-dn",
  "-c:v", "libvpx-vp9",
  "-pix_fmt", "yuva420p",
  "-b:v", "0",
  "-crf", String(crf),
  "-deadline", "realtime",
  "-cpu-used", "5",
  "-row-mt", "1",
  "-auto-alt-ref", "0",
  "-f", "webm",
  outputPath,
])
ffmpeg.arguments = ffmpegArgs

let inPipe = Pipe()
let errPipe = Pipe()
ffmpeg.standardInput = inPipe
ffmpeg.standardOutput = FileHandle.nullDevice
ffmpeg.standardError = errPipe

// Drain ffmpeg stderr concurrently so the pipe buffer never blocks.
let errLock = NSLock()
var errTail = Data()
errPipe.fileHandleForReading.readabilityHandler = { handle in
  let chunk = handle.availableData
  if chunk.isEmpty { return }
  errLock.withLock {
    errTail.append(chunk)
    if errTail.count > 2048 {
      errTail = errTail.suffix(2048)
    }
  }
}

do {
  try ffmpeg.run()
} catch {
  fail("Could not start ffmpeg (\(ffmpegBin)): \(error)")
}

let ciContext = CIContext(options: [.useSoftwareRenderer: false, .cacheIntermediates: false])
let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
let bounds = CGRect(x: 0, y: 0, width: width, height: height)

let segmentation = VNGeneratePersonSegmentationRequest()
segmentation.qualityLevel = qualityLevel
segmentation.outputPixelFormat = kCVPixelFormatType_OneComponent8

let pixelCount = width * height
let bgraByteCount = pixelCount * 4
var bgra = [UInt8](repeating: 0, count: bgraByteCount)
var mask = [UInt8](repeating: 0, count: pixelCount)

let ffmpegWriter = inPipe.fileHandleForWriting
var framesWritten = 0
var framesWithPerson = 0
var totalFgFraction = 0.0
var lastPercent = -1
let startedAt = Date()

while let sample = trackOutput.copyNextSampleBuffer() {
  let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
  var frameError: String? = nil

  autoreleasepool {
    guard let pixels = CMSampleBufferGetImageBuffer(sample) else { return }

    do {
      try VNImageRequestHandler(cvPixelBuffer: pixels, orientation: orientation, options: [:]).perform([segmentation])
    } catch {
      frameError = "Apple Vision could not segment the frame at \(num(pts, 2)) s: \(error)"
      return
    }

    var sourceImg = CIImage(cvPixelBuffer: pixels).oriented(orientation)
    if sourceImg.extent.origin != .zero {
      sourceImg = sourceImg.transformed(by: CGAffineTransform(translationX: -sourceImg.extent.origin.x, y: -sourceImg.extent.origin.y))
    }

    bgra.withUnsafeMutableBytes { rawBuf in
      ciContext.render(
        sourceImg,
        toBitmap: rawBuf.baseAddress!,
        rowBytes: width * 4,
        bounds: bounds,
        format: .BGRA8,
        colorSpace: colorSpace
      )
    }

    if let maskBuffer = segmentation.results?.first?.pixelBuffer {
      var maskImg = CIImage(cvPixelBuffer: maskBuffer)
      if maskImg.extent.origin != .zero {
        maskImg = maskImg.transformed(by: CGAffineTransform(translationX: -maskImg.extent.origin.x, y: -maskImg.extent.origin.y))
      }
      let sx = CGFloat(width) / max(maskImg.extent.width, 1)
      let sy = CGFloat(height) / max(maskImg.extent.height, 1)
      let scaledMask = maskImg.transformed(by: CGAffineTransform(scaleX: sx, y: sy))

      mask.withUnsafeMutableBytes { rawMask in
        ciContext.render(
          scaledMask,
          toBitmap: rawMask.baseAddress!,
          rowBytes: width,
          bounds: bounds,
          format: .R8,
          colorSpace: nil
        )
      }
    } else {
      for i in 0..<pixelCount { mask[i] = 0 }
    }

    // Write straight alpha into BGRA; zero RGB only where alpha is 0 so VP9 compresses the transparent background cleanly
    // without premultiplying semi-transparent hair and hand edges.
    var fgPixels = 0
    bgra.withUnsafeMutableBufferPointer { bgraPtr in
      mask.withUnsafeBufferPointer { maskPtr in
        for i in 0..<pixelCount {
          let a = maskPtr[i]
          let base = i &* 4
          if a == 0 {
            bgraPtr[base] = 0
            bgraPtr[base &+ 1] = 0
            bgraPtr[base &+ 2] = 0
            bgraPtr[base &+ 3] = 0
          } else {
            bgraPtr[base &+ 3] = a
            if a >= 128 { fgPixels &+= 1 }
          }
        }
      }
    }

    let fgFraction = Double(fgPixels) / Double(max(pixelCount, 1))
    totalFgFraction += fgFraction
    if fgPixels > 0 { framesWithPerson += 1 }

    do {
      try bgra.withUnsafeBytes { rawBuf in
        try ffmpegWriter.write(contentsOf: rawBuf)
      }
      framesWritten += 1
    } catch {
      frameError = "Could not write frame \(framesWritten) to ffmpeg: \(error)"
    }
  }

  if let err = frameError {
    try? ffmpegWriter.close()
    ffmpeg.terminate()
    fail(err)
  }

  let percent = Int(min(99, max(0, (pts - fromParam) / max(span, 0.001) * 100)))
  if percent >= lastPercent + 5 || (lastPercent < 0 && percent >= 0) {
    lastPercent = percent
    say([
      "progress": [
        "phase": "segment",
        "fraction": Double(percent) / 100.0,
        "detail": "\(framesWritten) frames (\(num(max(0, pts - fromParam), 1)) of \(num(span, 1)) s)",
      ]
    ])
  }
}

try? ffmpegWriter.close()
ffmpeg.waitUntilExit()
errPipe.fileHandleForReading.readabilityHandler = nil

if reader.status == .failed {
  fail("The recording stopped reading: \(reader.error.map { "\($0)" } ?? "unknown")")
}

if ffmpeg.terminationStatus != 0 {
  let msg = errLock.withLock {
    String(data: errTail, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }
  fail("ffmpeg stopped (\(ffmpeg.terminationStatus)): \(msg)")
}

if framesWritten == 0 {
  fail("No picture frames were read between \(num(fromParam, 2)) s and \(num(until, 2)) s.")
}

let sizeBytes = (try? FileManager.default.attributesOfItem(atPath: outputPath)[.size] as? NSNumber)?.doubleValue ?? 0
let elapsed = max(0.001, Date().timeIntervalSince(startedAt))
let rateFps = Double(framesWritten) / elapsed
let avgFgPct = Int((totalFgFraction / Double(framesWritten) * 100).rounded())

say([
  "done": [
    "notes": [
      "\(num(fromParam, 1))–\(num(until, 1)) s (\(num(span, 1)) s), Apple Vision \(qualityName), \(framesWritten) frames of \(width)x\(height) at \(num(fps, 2)) fps (\(num(rateFps, 1)) fps processed; person in \(framesWithPerson)/\(framesWritten) frames, avg \(avgFgPct)% of frame), VP9 alpha WebM (\(num(sizeBytes / 1_000_000, 2)) MB)."
    ]
  ]
])
