import { expect, it } from "vitest";
import { brand, createGrid, renderWord, rest, rows, width, type Pose } from "./ascii";

function frame(overrides: Partial<Pose> = {}) {
  const grid = createGrid();
  renderWord(grid, { ...rest, ...overrides });
  return grid;
}

it("正视图有八个独立字母，所有表面均由可打印 ASCII 字符绘制", () => {
  const { glyph } = frame({ yaw: 0, pitch: 0 });
  const columns = Array.from({ length: width }, (_, x) =>
    glyph.some((value, i) => i % width === x && value > 0) ? "#" : " ",
  );
  expect(brand).toBe("SAYACODE");
  expect(columns.join("").match(/#+/g)).toHaveLength(brand.length);
  expect(glyph.every((c) => !c || (c >= 33 && c <= 126))).toBe(true);
});

it("改变观察角度会交换左右两端的远近关系", () => {
  const peak = (yaw: number) => {
    const { depth } = frame({ yaw });
    return depth.indexOf(Math.max(...depth)) % width;
  };
  expect(peak(-0.4)).toBeGreaterThan(width * 0.8);
  expect(peak(0.4)).toBeLessThan(width * 0.2);
});

it("波浪从触发侧开始，不会在另一侧或复用的帧中留下字符", () => {
  const grid = frame();
  const still = grid.glyph.slice();
  renderWord(grid, { ...rest, wave: 0.16, origin: 0 });
  const changes = grid.glyph.map((value, i) => Number(value !== still[i]));
  expect(changes.some(Boolean)).toBe(true);
  expect(changes.every((v, i) => !v || i % width < width * 0.5)).toBe(true);
  renderWord(grid, rest);
  expect(grid.glyph).toEqual(still);
});

it("在交互极限角度下，所有字母与弹起动画均在画布内", () => {
  for (const yaw of [-0.41, 0, 0.41]) {
    for (const pitch of [0.13, 0.71]) {
      for (const wave of [0, 0.26, 0.5, 0.75]) {
        const { glyph } = frame({ yaw, pitch, wave });
        expect(
          glyph.every(
            (c, i) =>
              !c ||
              (i >= width && i < width * (rows - 1) && i % width > 0 && i % width < width - 1),
          ),
        ).toBe(true);
      }
    }
  }
});
