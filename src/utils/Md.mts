import UTable from "./Table.mts";
import UArray from "./UArray.mts";
import UType from "./UType.mts";

namespace Md {
  export namespace Table {
    export function from<
      Table extends UTable<string | number, string | number>,
    >(
      table: Table,
      columns = Object.keys(table[0] || {}) as UType.Narrow<
        (keyof Table[number])[],
        (string | number)[]
      >,
    ) {
      const columnWidths = columns.map((column) =>
        Math.max(
          `${column}`.length,
          UArray.maxBy(
            table.map((record) => `${record[column]}`.length),
            (value) => value,
          ) || 0,
        ),
      );
      return (
        `| ${columns.map((column, i) => `${column}`.padEnd(columnWidths[i]!)).join(" | ")} |\n` +
        `| ${columns.map((_, i) => "-".repeat(columnWidths[i]!)).join(" | ")} |\n` +
        table
          .map(
            (record) =>
              `| ${columns.map((column, i) => `${record[column]}`.padEnd(columnWidths[i]!)).join(" | ")} |`,
          )
          .join("\n") +
        "\n"
      );
    }
  }
}

export default Md;
