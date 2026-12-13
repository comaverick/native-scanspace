import Foundation
import simd

/// Finds furniture in the photos taken so far and keeps, for each piece, which sides it has been photographed
/// from, at two heights (phone at waist, about 0.8 m, and at chest, about 1.4 m), so the scanner can ask the person to
/// circle a piece twice until every side they can reach is in a photo from both. Moved furniture shows the sides no
/// photo saw as holes or smears, and its top and lower front need the two heights.
///
/// Thread-safe: `ingest` runs on the reconstruction queue, `items` / `exportDictionary` on any thread.
final class FurnitureOrbitTracker {
  struct Item {
    let center: SIMD2<Float>
    let size: SIMD2<Float>
    /// Bit `b` set: photographed from the 45 degree sector `b` around the piece (0 = toward -Z, clockwise from above),
    /// with the phone low (waist) or high (chest).
    let seenLow: UInt8
    let seenHigh: UInt8
    /// Sectors with room to stand in, at least one.
    let reachableSides: UInt8
    let photos: Int

    var seenSides: UInt8 { seenLow | seenHigh }
    var lowCount: Int { (seenLow & reachableSides).nonzeroBitCount }
    var highCount: Int { (seenHigh & reachableSides).nonzeroBitCount }
    var seenCount: Int { (seenSides & reachableSides).nonzeroBitCount }
    var neededCount: Int { reachableSides.nonzeroBitCount }
    var progress: Float { Float(lowCount + highCount) / Float(max(1, 2 * neededCount)) }
    var isDone: Bool { progress >= FurnitureOrbitTracker.doneShare }
    func band(_ high: Bool) -> UInt8 { high ? seenHigh : seenLow }
    func isBandDone(_ high: Bool) -> Bool {
      Float((band(high) & reachableSides).nonzeroBitCount) / Float(max(1, neededCount)) >= FurnitureOrbitTracker.doneShare
    }
  }

  enum Step {
    case left
    case right
    /// This height is done all round: circle again with the phone lower (waist) or higher (chest)
    case lower
    case raise
  }

  struct Focus {
    let index: Int
    let item: Item
    let step: Step?
  }

  static let doneShare: Float = 0.75
  /// Camera height above the floor that splits the low (waist, ~0.9 m) and high (chest, ~1.5 m) rounds. Scan
  /// a6bfdee1 held the phone at 1.3-1.75 m nearly all the time, and a lowered phone stops at about 1.1 m.
  static let highCameraM: Float = 1.2
  private static let cellM: Float = 0.10
  private static let sides = 8
  private static let minHeightM: Float = 0.12
  private static let maxHeightM: Float = 1.9
  /// Points this close to a wall are the wall, or a piece flat against it.
  private static let wallMarginM: Float = 0.35
  private static let minHits = 3
  private static let minCells = 5
  /// Neighbouring columns join only when their tops are this close.
  private static let sameHeightM: Float = 0.35
  private static let maxItems = 12
  private static let maxCells = 60_000
  /// A side counts once this share of the piece's cells was photographed from it.
  private static let sideCellShare: Float = 0.25
  private static let recomputeSec: TimeInterval = 1.0
  /// Camera this close (straight-line, in 3D) to a point counts as a close photo of it: about an arm's length. 1.2 m in
  /// the floor plane was met everywhere in a 2.2 m wide room (scan 194c0d84), so the step never asked.
  static let closeM: Float = 0.7
  /// Tall pieces: top at least this high, standing within this distance of a wall
  private static let tallMinTopM: Float = 0.9
  private static let tallWallM: Float = 0.75
  private static let tallMinCells = 8
  private static let tallMinDepthM: Float = 0.25
  static let tallDoneShare: Float = 0.6

  private struct Cell {
    var hits: Int = 0
    var minY: Float = .greatestFiniteMagnitude
    var maxY: Float = -.greatestFiniteMagnitude
    var sides: UInt8 = 0
    var sidesHigh: UInt8 = 0
    var lastPhoto: Int = -1
    /// Sectors this cell was photographed from at close range (camera within `closeM`)
    var closeSides: UInt8 = 0
  }

  /// A tall piece standing against a wall (shelf, cabinet, wardrobe): the walk-around never circles it, and its
  /// shelves and sides come out torn unless someone steps in close. Done once most of its front has a close photo
  /// from at least two directions (straight on and from a side).
  struct TallItem {
    let center: SIMD2<Float>
    let size: SIMD2<Float>
    let height: Float
    /// Share of its cells with a close photo
    let closeShare: Float
    /// Directions it has close photos from
    let closeSides: Int
    var isDone: Bool { closeShare >= FurnitureOrbitTracker.tallDoneShare && closeSides >= 2 }
  }

  private struct ColumnKey: Hashable {
    let x: Int32
    let z: Int32
  }

  private struct CellKey: Hashable {
    let x: Int32
    let y: Int32
    let z: Int32
  }

  private let lock = NSLock()
  private var cells: [CellKey: Cell] = [:]
  private var photoCount = 0
  private var cachedItems: [Item] = []
  private var cachedAt: TimeInterval = 0
  private var cachedPhotoCount = -1
  private var cachedTall: [TallItem] = []
  private var cachedTallPhotoCount = -1
  private var cachedTallAt: TimeInterval = 0
  private var closePromptsShown = 0
  private var promptsShown = 0
  private var promptSeconds: Double = 0
  private var lastPromptAt: TimeInterval = 0
  private var floorY: Float?

  /// The floor height once known; until then photos count as taken high.
  func setFloorY(_ y: Float?) {
    lock.lock()
    floorY = y
    lock.unlock()
  }

  /// Whether a phone at this height counts as the high (chest) round.
  func isHigh(cameraY: Float) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    guard let f = floorY else { return true }
    return cameraY - f >= Self.highCameraM
  }

  func reset() {
    lock.lock()
    defer { lock.unlock() }
    cells.removeAll(keepingCapacity: true)
    photoCount = 0
    cachedItems = []
    cachedAt = 0
    cachedPhotoCount = -1
    cachedTall = []
    cachedTallPhotoCount = -1
    cachedTallAt = 0
    closePromptsShown = 0
    promptsShown = 0
    promptSeconds = 0
    lastPromptAt = 0
    floorY = nil
  }

  /// Adds one saved photo's depth points (world space; points never measured are zero).
  func ingest(points: [SIMD3<Float>], cameraPos: SIMD3<Float>) {
    guard !points.isEmpty else { return }
    lock.lock()
    defer { lock.unlock() }
    let photo = photoCount
    photoCount += 1
    let high = floorY.map { cameraPos.y - $0 >= Self.highCameraM } ?? true
    let stride = max(1, points.count / 4000)
    var i = 0
    while i < points.count {
      let p = points[i]
      i += stride
      guard p.x.isFinite, p.y.isFinite, p.z.isFinite, p != .zero else { continue }
      let y = p.y
      let toCam = SIMD2<Float>(cameraPos.x - p.x, cameraPos.z - p.z)
      let dist = simd_length(toCam)
      guard dist > 0.3, dist < 4.0 else { continue }
      let key = CellKey(x: Int32(floor(p.x / Self.cellM)), y: Int32(floor(p.y / Self.cellM)), z: Int32(floor(p.z / Self.cellM)))
      if cells[key] == nil && cells.count >= Self.maxCells { continue }
      var cell = cells[key] ?? Cell()
      if cell.lastPhoto != photo {
        cell.hits += 1
        cell.lastPhoto = photo
      }
      cell.minY = min(cell.minY, y)
      cell.maxY = max(cell.maxY, y)
      let bit = UInt8(1 << Self.sector(of: toCam))
      if high { cell.sidesHigh |= bit } else { cell.sides |= bit }
      if simd_distance(p, cameraPos) < Self.closeM { cell.closeSides |= bit }
      cells[key] = cell
    }
  }

  /// Sector of a direction in the XZ plane: 0 toward -Z, then clockwise seen from above.
  private static func sector(of dir: SIMD2<Float>) -> Int {
    var a = atan2(dir.x, -dir.y) / (2 * .pi)
    if a < 0 { a += 1 }
    return min(sides - 1, Int(floor(a * Float(sides) + 0.5)) % sides)
  }

  private static func sectorDir(_ s: Int) -> SIMD2<Float> {
    let a = Float(s) / Float(sides) * 2 * .pi
    return SIMD2<Float>(sin(a), -cos(a))
  }

  /// Furniture pieces found so far, biggest first. Recomputed at most once a second.
  func items(polygon: [SIMD2<Float>], floorY: Float, now: TimeInterval) -> [Item] {
    lock.lock()
    defer { lock.unlock() }
    if cachedPhotoCount == photoCount || now - cachedAt < Self.recomputeSec {
      if cachedPhotoCount >= 0 { return cachedItems }
    }
    cachedItems = computeItems(polygon: polygon, floorY: floorY)
    cachedAt = now
    cachedPhotoCount = photoCount
    return cachedItems
  }

  /// Caller holds `lock`.
  private func computeItems(polygon: [SIMD2<Float>], floorY: Float) -> [Item] {
    guard polygon.count >= 3 else { return [] }
    // Columns from the cells between just above the floor and head height
    var columns: [ColumnKey: Cell] = [:]
    for (key, cell) in cells {
      let h = cell.minY - floorY
      guard h > Self.minHeightM, cell.maxY - floorY < Self.maxHeightM else { continue }
      let ck = ColumnKey(x: key.x, z: key.z)
      var col = columns[ck] ?? Cell()
      col.hits = max(col.hits, cell.hits)
      col.minY = min(col.minY, cell.minY)
      col.maxY = max(col.maxY, cell.maxY)
      col.sides |= cell.sides
      col.sidesHigh |= cell.sidesHigh
      columns[ck] = col
    }
    var keep: [ColumnKey: Cell] = [:]
    for (key, cell) in columns where cell.hits >= Self.minHits && cell.maxY - cell.minY > 0.08 || cell.hits >= Self.minHits * 2 {
      let c = SIMD2<Float>((Float(key.x) + 0.5) * Self.cellM, (Float(key.z) + 0.5) * Self.cellM)
      guard Self.inside(c, polygon), Self.edgeDistance(c, polygon) > Self.wallMarginM else { continue }
      keep[key] = cell
    }

    var label: [ColumnKey: Int] = [:]
    var groups: [[ColumnKey]] = []
    for start in keep.keys where label[start] == nil {
      var members: [ColumnKey] = []
      var stack = [start]
      label[start] = groups.count
      while let cur = stack.popLast() {
        members.append(cur)
        let curTop = keep[cur]!.maxY
        // Side-to-side neighbours of about the same height: a desk next to a cabinet stays two pieces
        for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
          let n = ColumnKey(x: cur.x + Int32(dx), z: cur.z + Int32(dz))
          if let other = keep[n], label[n] == nil, abs(other.maxY - curTop) < Self.sameHeightM {
            label[n] = groups.count
            stack.append(n)
          }
        }
      }
      groups.append(members)
    }

    var items: [Item] = []
    for members in groups where members.count >= Self.minCells {
      var lo = SIMD2<Float>(repeating: .greatestFiniteMagnitude)
      var hi = SIMD2<Float>(repeating: -.greatestFiniteMagnitude)
      var sideCells = [Int](repeating: 0, count: Self.sides)
      var sideCellsHigh = [Int](repeating: 0, count: Self.sides)
      var photos = 0
      for key in members {
        let c = SIMD2<Float>(Float(key.x) * Self.cellM, Float(key.z) * Self.cellM)
        lo = simd_min(lo, c)
        hi = simd_max(hi, c + Self.cellM)
        let cell = keep[key]!
        photos = max(photos, cell.hits)
        for s in 0..<Self.sides where cell.sides & UInt8(1 << s) != 0 { sideCells[s] += 1 }
        for s in 0..<Self.sides where cell.sidesHigh & UInt8(1 << s) != 0 { sideCellsHigh[s] += 1 }
      }
      let center = (lo + hi) * 0.5
      let size = hi - lo
      var seen: UInt8 = 0
      var seenHigh: UInt8 = 0
      var reachable: UInt8 = 0
      for s in 0..<Self.sides {
        if Float(sideCells[s]) >= Float(members.count) * Self.sideCellShare { seen |= UInt8(1 << s) }
        if Float(sideCellsHigh[s]) >= Float(members.count) * Self.sideCellShare { seenHigh |= UInt8(1 << s) }
        // Where someone would stand on this side: just past the piece's edge in that direction
        let dir = Self.sectorDir(s)
        let reach = abs(dir.x) * size.x * 0.5 + abs(dir.y) * size.y * 0.5 + 0.6
        let stand = center + dir * reach
        if Self.inside(stand, polygon) && Self.edgeDistance(stand, polygon) > 0.2 { reachable |= UInt8(1 << s) }
      }
      if reachable == 0 { reachable = (seen | seenHigh) == 0 ? 1 : (seen | seenHigh) }
      items.append(Item(center: center, size: size, seenLow: seen, seenHigh: seenHigh, reachableSides: reachable, photos: photos))
    }
    items.sort { $0.size.x * $0.size.y > $1.size.x * $1.size.y }
    return Array(items.prefix(Self.maxItems))
  }

  /// Tall pieces against the walls, biggest first. Recomputed at most once a second.
  func tallItems(polygon: [SIMD2<Float>], floorY: Float, now: TimeInterval) -> [TallItem] {
    lock.lock()
    defer { lock.unlock() }
    if cachedTallPhotoCount == photoCount || now - cachedTallAt < Self.recomputeSec {
      if cachedTallPhotoCount >= 0 { return cachedTall }
    }
    cachedTall = computeTallItems(polygon: polygon, floorY: floorY)
    cachedTallAt = now
    cachedTallPhotoCount = photoCount
    return cachedTall
  }

  /// Caller holds `lock`.
  private func computeTallItems(polygon: [SIMD2<Float>], floorY: Float) -> [TallItem] {
    guard polygon.count >= 3 else { return [] }
    var columns: [ColumnKey: Cell] = [:]
    for (key, cell) in cells where cell.hits >= Self.minHits {
      let top = cell.maxY - floorY
      guard top > 0.05, top < Self.maxHeightM + 0.3 else { continue }
      let ck = ColumnKey(x: key.x, z: key.z)
      var col = columns[ck] ?? Cell()
      col.hits = max(col.hits, cell.hits)
      col.minY = min(col.minY, cell.minY)
      col.maxY = max(col.maxY, cell.maxY)
      col.closeSides |= cell.closeSides
      columns[ck] = col
    }
    var keep: [ColumnKey: Cell] = [:]
    for (key, col) in columns where col.maxY - floorY >= Self.tallMinTopM && col.minY - floorY < 0.5 {
      let c = SIMD2<Float>((Float(key.x) + 0.5) * Self.cellM, (Float(key.z) + 0.5) * Self.cellM)
      guard Self.inside(c, polygon) else { continue }
      let e = Self.edgeDistance(c, polygon)
      // Off the wall surface itself, but near enough that the walk-around rounds leave it out
      guard e > 0.08, e < Self.tallWallM else { continue }
      keep[key] = col
    }
    var label = Set<ColumnKey>()
    var out: [TallItem] = []
    for start in keep.keys where !label.contains(start) {
      var members: [ColumnKey] = []
      var stack = [start]
      label.insert(start)
      while let cur = stack.popLast() {
        members.append(cur)
        for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
          let n = ColumnKey(x: cur.x + Int32(dx), z: cur.z + Int32(dz))
          if keep[n] != nil, !label.contains(n) {
            label.insert(n)
            stack.append(n)
          }
        }
      }
      guard members.count >= Self.tallMinCells else { continue }
      var lo = SIMD2<Float>(repeating: .greatestFiniteMagnitude)
      var hi = SIMD2<Float>(repeating: -.greatestFiniteMagnitude)
      var top: Float = 0
      var close = 0
      var sides: UInt8 = 0
      for key in members {
        let c = SIMD2<Float>(Float(key.x) * Self.cellM, Float(key.z) * Self.cellM)
        lo = simd_min(lo, c)
        hi = simd_max(hi, c + Self.cellM)
        let col = keep[key]!
        top = max(top, col.maxY - floorY)
        if col.closeSides != 0 { close += 1 }
        sides |= col.closeSides
      }
      // A thin strip along a wall is the wall itself, a bit off the room outline: a piece reaches out from it
      var nearE = Float.greatestFiniteMagnitude
      var farE: Float = 0
      for key in members {
        let e = Self.edgeDistance(SIMD2<Float>((Float(key.x) + 0.5) * Self.cellM, (Float(key.z) + 0.5) * Self.cellM), polygon)
        nearE = min(nearE, e)
        farE = max(farE, e)
      }
      guard farE - nearE >= Self.tallMinDepthM - Self.cellM else { continue }
      out.append(TallItem(center: (lo + hi) * 0.5, size: hi - lo, height: top,
                          closeShare: Float(close) / Float(members.count), closeSides: sides.nonzeroBitCount))
    }
    out.sort { $0.size.x * $0.size.y * $0.height > $1.size.x * $1.size.y * $1.height }
    return Array(out.prefix(Self.maxItems))
  }

  /// The unfinished tall piece the camera is looking at from too far away, if any.
  func closeFocus(tall: [TallItem], cameraPos: SIMD2<Float>, cameraDir: SIMD2<Float>) -> Int? {
    let dirLen = simd_length(cameraDir)
    guard dirLen > 1e-3 else { return nil }
    let fwd = cameraDir / dirLen
    var best: (index: Int, score: Float)? = nil
    for (i, item) in tall.enumerated() where !item.isDone {
      let toItem = item.center - cameraPos
      let dist = simd_length(toItem)
      guard dist < 4.0 else { continue }
      let cosA = dist > 1e-3 ? simd_dot(toItem / dist, fwd) : 1
      guard cosA > cos(Float.pi / 5) else { continue }
      let score = cosA - dist * 0.1
      if best == nil || score > best!.score { best = (i, score) }
    }
    return best?.index
  }

  func noteClosePrompt() {
    lock.lock()
    closePromptsShown += 1
    lock.unlock()
  }

  /// The unfinished piece the camera is looking at, and which way to step to reach a side not photographed yet at
  /// the phone's current height. When this height is done all round, the step asks for the other height.
  func focus(items: [Item], cameraPos: SIMD2<Float>, cameraDir: SIMD2<Float>, high: Bool = true) -> Focus? {
    let dirLen = simd_length(cameraDir)
    guard dirLen > 1e-3 else { return nil }
    let fwd = cameraDir / dirLen
    var best: (index: Int, score: Float)? = nil
    for (i, item) in items.enumerated() where !item.isDone {
      let toItem = item.center - cameraPos
      let dist = simd_length(toItem)
      guard dist > 0.3, dist < 3.5 else { continue }
      let cosA = simd_dot(toItem / dist, fwd)
      guard cosA > cos(Float.pi / 6) else { continue }
      let score = cosA - dist * 0.1
      if best == nil || score > best!.score { best = (i, score) }
    }
    guard let pick = best else { return nil }
    let item = items[pick.index]
    let fromItem = cameraPos - item.center
    let here = Self.sector(of: fromItem)
    if item.isBandDone(high) {
      return Focus(index: pick.index, item: item, step: high ? .lower : .raise)
    }
    let seenHere = item.band(high)
    var nearest: Int? = nil
    for s in 0..<Self.sides where item.reachableSides & UInt8(1 << s) != 0 && seenHere & UInt8(1 << s) == 0 {
      var d = s - here
      while d > Self.sides / 2 { d -= Self.sides }
      while d < -Self.sides / 2 { d += Self.sides }
      if nearest == nil || abs(d) < abs(nearest!) { nearest = d }
    }
    var step: Step? = nil
    if let d = nearest, d != 0 {
      // Sectors go clockwise seen from above; facing the piece, clockwise around it is a step to the left.
      step = d > 0 ? .left : .right
    }
    return Focus(index: pick.index, item: item, step: step)
  }

  func notePrompt(shown: Bool, at timestamp: TimeInterval) {
    lock.lock()
    defer { lock.unlock() }
    if shown {
      if lastPromptAt > 0 {
        promptSeconds += min(1.0, max(0, timestamp - lastPromptAt))
      } else {
        promptsShown += 1
      }
      lastPromptAt = timestamp
    } else {
      lastPromptAt = 0
    }
  }

  /// For the scan audit: every piece with its sides, in room coordinates shifted by `minX` / `minZ`.
  func exportDictionary(polygon: [SIMD2<Float>], floorY: Float, minX: Float, minZ: Float) -> [String: Any] {
    lock.lock()
    let found = computeItems(polygon: polygon, floorY: floorY)
    let tall = computeTallItems(polygon: polygon, floorY: floorY)
    let closeShown = closePromptsShown
    let shown = promptsShown
    let seconds = promptSeconds
    lock.unlock()
    return [
      "items": found.map { Self.itemDictionary($0, minX: minX, minZ: minZ) },
      "done": found.filter(\.isDone).count,
      "promptsShown": shown,
      "promptSeconds": (seconds * 10).rounded() / 10,
      "tallItems": tall.map { Self.tallDictionary($0, minX: minX, minZ: minZ) },
      "closePromptsShown": closeShown
    ]
  }

  static func itemDictionary(_ item: Item, minX: Float, minZ: Float) -> [String: Any] {
    [
      "x": Double(((item.center.x - minX) * 100).rounded() / 100),
      "z": Double(((item.center.y - minZ) * 100).rounded() / 100),
      "w": Double((item.size.x * 100).rounded() / 100),
      "d": Double((item.size.y * 100).rounded() / 100),
      "sides": item.seenCount,
      "sidesLow": item.lowCount,
      "sidesHigh": item.highCount,
      "sidesNeeded": item.neededCount,
      "photos": item.photos,
      "done": item.isDone
    ]
  }

  static func tallDictionary(_ item: TallItem, minX: Float, minZ: Float) -> [String: Any] {
    [
      "x": Double(((item.center.x - minX) * 100).rounded() / 100),
      "z": Double(((item.center.y - minZ) * 100).rounded() / 100),
      "w": Double((item.size.x * 100).rounded() / 100),
      "d": Double((item.size.y * 100).rounded() / 100),
      "h": Double((item.height * 100).rounded() / 100),
      "closeShare": Double((item.closeShare * 100).rounded() / 100),
      "closeSides": item.closeSides,
      "done": item.isDone
    ]
  }

  private static func inside(_ p: SIMD2<Float>, _ poly: [SIMD2<Float>]) -> Bool {
    var c = false
    var j = poly.count - 1
    for i in 0..<poly.count {
      let a = poly[i], b = poly[j]
      if (a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x { c.toggle() }
      j = i
    }
    return c
  }

  private static func edgeDistance(_ p: SIMD2<Float>, _ poly: [SIMD2<Float>]) -> Float {
    var best = Float.greatestFiniteMagnitude
    for i in 0..<poly.count {
      let a = poly[i], b = poly[(i + 1) % poly.count]
      let ab = b - a
      let t = max(0, min(1, simd_dot(p - a, ab) / max(1e-6, simd_length_squared(ab))))
      best = min(best, simd_length(p - (a + ab * t)))
    }
    return best
  }
}
