import { Schema } from "effect";

// Column helpers. A column is an effect Schema; the model property type is
// the schema's decoded Type. Database column names are the snake_cased
// property names (see Reflect.columnName).
namespace Column {
  export type Any = Schema.Top;

  export type Props<Columns> = {
    [K in keyof Columns]: Schema.Schema.Type<Columns[K]>;
  };
}

export default Column;
