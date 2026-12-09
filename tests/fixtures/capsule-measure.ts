export function measureCapsuleInk(pixels: Uint8Array, width: number, height: number) {
  let pillMinX = width, pillMaxX = -1, pillMinY = height, pillMaxY = -1
  let inkMinX = width, inkMaxX = -1, inkMinY = height, inkMaxY = -1
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const value = pixels[(row * width + column) * 4]
    if (value > 0) {
      pillMinX = Math.min(pillMinX, column); pillMaxX = Math.max(pillMaxX, column)
      pillMinY = Math.min(pillMinY, row); pillMaxY = Math.max(pillMaxY, row)
    }
    if (value > 96) {
      inkMinX = Math.min(inkMinX, column); inkMaxX = Math.max(inkMaxX, column)
      inkMinY = Math.min(inkMinY, row); inkMaxY = Math.max(inkMaxY, row)
    }
  }
  return { pillMinX, pillMaxX, pillMinY, pillMaxY, inkMinX, inkMaxX, inkMinY, inkMaxY,
    leftPad: inkMinX - pillMinX, rightPad: pillMaxX - inkMaxX, inkCenterY: (inkMinY + inkMaxY + 1) / 2 }
}
