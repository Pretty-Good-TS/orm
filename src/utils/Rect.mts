import Chainable from "./Chainable.mts";
import Position from "./Position.mts";
import UNumber from "./UNumber.mts";

type Rect = Position & Rect.Size;

namespace Rect {
  export type Size = Record<(typeof Size.fields)[number], number>;

  export namespace Size {
    export const fields = ["width", "height"] as const;
  }

  export const fields = [...Position.fields, ...Size.fields];

  export const shrink = (rect: Rect, edges: Partial<Edges>) => ({
    x: rect.x + (edges.left ?? 0),
    y: rect.y + (edges.top ?? 0),
    width: rect.width - (edges.left ?? 0) - (edges.right ?? 0),
    height: rect.height - (edges.top ?? 0) - (edges.bottom ?? 0),
  });

  export function intersectionRatio(rect: Rect, root: Rect) {
    const intersectionWidth = Math.max(
      0,
      Math.min(rect.x + rect.width, root.x + root.width) -
        Math.max(rect.x, root.x),
    );
    const intersectionHeight = Math.max(
      0,
      Math.min(rect.y + rect.height, root.y + root.height) -
        Math.max(rect.y, root.y),
    );

    return (
      (intersectionWidth * intersectionHeight) / (rect.width * rect.height)
    );
  }

  export const normalize = (rect: Rect) => ({
    x: rect.x + Math.min(rect.width, 0),
    y: rect.y + Math.min(rect.height, 0),
    width: Math.abs(rect.width),
    height: Math.abs(rect.height),
  });

  export const snapToGrid = (rect: Rect, cellSize: number) => ({
    ...Position.snapToGrid(rect, cellSize),
    ...Size.snapToGrid(rect, cellSize),
  });

  export const transpose = (rect: Rect) => ({
    ...Position.transpose(rect),
    ...Size.transpose(rect),
  });

  export const clamp = Chainable.create(
    Chainable.wrapFactory(
      ({ preserveAspectRatio = false }) =>
        (rect: Rect, constraints: Rect.Size) => {
          const aspectRatio = rect.width / rect.height || 0;

          const width = UNumber.clamp(rect.width, {
            max: Math.min(
              constraints.width,
              preserveAspectRatio ? constraints.height * aspectRatio : Infinity,
            ),
          });
          const height = UNumber.clamp(rect.height, {
            max: Math.min(
              constraints.height,
              preserveAspectRatio ? constraints.width / aspectRatio : Infinity,
            ),
          });

          return {
            width,
            height,
            x: UNumber.clamp(rect.x, {
              min: 0,
              max: constraints.width - width,
            }),
            y: UNumber.clamp(rect.y, {
              min: 0,
              max: constraints.height - height,
            }),
          };
        },
    ),
    {
      preserveAspectRatio: { preserveAspectRatio: true },
      with: () => (options: { preserveAspectRatio?: boolean }) => options,
    },
  );

  export namespace Size {
    export function preserveAspectRatio(size: Size, aspectRatio: number) {
      const width =
        (Math.abs(size.width) + Math.abs(size.height * aspectRatio)) / 2;

      return {
        width: width * Math.sign(size.width),
        height: (width / aspectRatio) * Math.sign(size.height),
      };
    }

    export const snapToGrid = (size: Size, cellSize: number) => ({
      width: UNumber.round(size.width, cellSize),
      height: UNumber.round(size.height, cellSize),
    });

    export const transpose = (size: Size) => ({
      width: size.height,
      height: size.width,
    });
  }

  export type Edges = {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
}

export default Rect;
