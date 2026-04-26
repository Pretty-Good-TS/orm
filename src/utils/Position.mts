import UNumber from "./UNumber.mts";

type Position = Record<(typeof Position.fields)[number], number>;

namespace Position {
  export const fields = ["x", "y"] as const;

  export const snapToGrid = (position: Position, cellSize: number) => ({
    x: UNumber.round(position.x, cellSize),
    y: UNumber.round(position.y, cellSize),
  });

  export const transpose = (position: Position) => ({
    x: position.y,
    y: position.x,
  });
}

export default Position;
