import Foundation
import Vision

for path in CommandLine.arguments.dropFirst() {
    let request = VNDetectFaceRectanglesRequest()
    do {
        try VNImageRequestHandler(url: URL(fileURLWithPath: path)).perform([request])
        let face = request.results?.max { lhs, rhs in
            lhs.boundingBox.width * lhs.boundingBox.height < rhs.boundingBox.width * rhs.boundingBox.height
        }
        if let box = face?.boundingBox {
            print("\(box.midX) \(1 - box.midY)")
        } else {
            print("-")
        }
    } catch {
        print("-")
    }
}
