// A hidden WebKit view for checks that need a real browser engine. Burl's
// window is a WKWebView; this is one that never appears on screen: the app
// may not activate (.prohibited), and its borderless window sits far off
// screen and is never ordered in. Nothing takes focus or shows up in the Dock.
//
// It loads a page and lets the page drive. Each time, it calls
// `await window.probe.next(previousResult)` and runs the command it gets:
//   { kind: "snap", rows: [{ name, y, color: "#35c4a6", tol }] }
//       snapshot the view; for each row, the x ranges (CSS px) whose pixels
//       are within `tol` of `color` → { runs: { name: "384-385, 470" } }
//   { kind: "log", text }        print a line
//   { kind: "done", ok, text }   print and exit (0 when ok)
//
// Usage: webkit-probe <folder the page may read> <page.html> [width height]
// Built and run by `make probe` (macOS only; not part of `make test`).

import Cocoa
import WebKit

let args = CommandLine.arguments
guard args.count >= 3 else {
  print("usage: webkit-probe <folder the page may read> <page.html> [width height]")
  exit(64)
}
let readable = URL(fileURLWithPath: args[1]).standardizedFileURL
let page = URL(fileURLWithPath: args[2]).standardizedFileURL
let W = args.count > 3 ? Int(args[3]) ?? 1000 : 1000
let H = args.count > 4 ? Int(args[4]) ?? 700 : 700

final class Probe: NSObject, WKNavigationDelegate {
  let web = WKWebView(frame: NSRect(x: 0, y: 0, width: W, height: H))
  var window: NSWindow!

  func start() {
    window = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: W, height: H), styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = web
    web.navigationDelegate = self
    web.loadFileURL(page, allowingReadAccessTo: readable)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { step(nil) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail("load failed: \(error)") }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail("load failed: \(error)") }

  func fail(_ s: String) {
    print(s)
    exit(3)
  }

  func step(_ input: Any?) {
    web.callAsyncJavaScript("return JSON.stringify(await window.probe.next(input))", arguments: ["input": input ?? NSNull()], in: nil, in: .page) { result in
      switch result {
      case .failure(let e): self.fail("JS error: \(e)")
      case .success(let v):
        guard let s = v as? String, let data = s.data(using: .utf8), let cmd = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
          return self.fail("not a command: \(String(describing: v))")
        }
        self.run(cmd)
      }
    }
  }

  func run(_ cmd: [String: Any]) {
    switch cmd["kind"] as? String {
    case "log":
      print(cmd["text"] as? String ?? "")
      step(nil)
    case "snap":
      snap(cmd)
    case "done":
      if let t = cmd["text"] as? String { print(t) }
      exit((cmd["ok"] as? Bool) == true ? 0 : 1)
    default:
      fail("unknown command \(cmd)")
    }
  }

  func snap(_ cmd: [String: Any]) {
    let cfg = WKSnapshotConfiguration()
    cfg.rect = NSRect(x: 0, y: 0, width: W, height: H)
    // let the page lay out and paint the state it just set
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
      self.web.takeSnapshot(with: cfg) { img, err in
        guard let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else {
          return self.fail("snapshot failed: \(String(describing: err))")
        }
        var out: [String: String] = [:]
        for row in cmd["rows"] as? [[String: Any]] ?? [] {
          let name = row["name"] as? String ?? "row"
          let y = (row["y"] as? NSNumber)?.intValue ?? 0
          let tol = CGFloat((row["tol"] as? NSNumber)?.doubleValue ?? 40)
          out[name] = self.runs(rep, y: y, hex: row["color"] as? String ?? "#000000", tol: tol)
        }
        self.step(["runs": out])
      }
    }
  }

  // x positions (CSS px) on row y where any device pixel is within tol of the colour.
  func runs(_ rep: NSBitmapImageRep, y: Int, hex: String, tol: CGFloat) -> String {
    let n = Int(hex.trimmingCharacters(in: CharacterSet(charactersIn: "# ")), radix: 16) ?? 0
    let (R, G, B) = (CGFloat((n >> 16) & 255), CGFloat((n >> 8) & 255), CGFloat(n & 255))
    let scale = max(1, rep.pixelsWide / W)
    var xs: [Int] = []
    for x in 0..<W {
      var hit = false
      for sx in 0..<scale {
        guard let c = rep.colorAt(x: x * scale + sx, y: y * scale)?.usingColorSpace(.sRGB) else { continue }
        if abs(c.redComponent * 255 - R) < tol && abs(c.greenComponent * 255 - G) < tol && abs(c.blueComponent * 255 - B) < tol { hit = true }
      }
      if hit { xs.append(x) }
    }
    var parts: [String] = []
    var i = 0
    while i < xs.count {
      var j = i
      while j + 1 < xs.count && xs[j + 1] == xs[j] + 1 { j += 1 }
      parts.append(xs[i] == xs[j] ? "\(xs[i])" : "\(xs[i])-\(xs[j])")
      i = j + 1
    }
    return parts.isEmpty ? "none" : parts.joined(separator: ", ")
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let probe = Probe()
probe.start()
DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
  print("timed out")
  exit(2)
}
app.run()
