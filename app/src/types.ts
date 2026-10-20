// The block format, as TypeScript. process.schema.json is the source of truth; keep these in step.

export type FieldType = "text" | "longtext" | "number" | "date" | "file" | "choice";

export interface Arrow {
  to: string;
  when?: string;
  label?: string;
}

export interface Option {
  label: string;
  value: string;
  to: string;
}

export interface Field {
  name: string;
  label: string;
  type: FieldType;
  options?: { label: string; value: string }[];
  help?: string;
  required?: boolean;
}

interface Base {
  id: string;
  title: string;
}

export interface QuestionBlock extends Base {
  type: "question";
  text: string;
  help?: string;
  options: Option[];
}

export interface FieldsBlock extends Base {
  type: "fields";
  text: string;
  help?: string;
  fields: Field[];
  arrows: Arrow[];
}

export interface InfoBlock extends Base {
  type: "info";
  text: string;
  arrows?: Arrow[];
}

export interface CardBlock extends Base {
  type: "card";
  text: string;
  rows: { who: string; what: string }[];
  yours: number;
  arrows?: Arrow[];
}

export interface FileBlock extends Base {
  type: "file";
  text: string;
  file: string;
  arrows?: Arrow[];
}

export interface LinkBlock extends Base {
  type: "link";
  text: string;
  url: string;
  arrows?: Arrow[];
}

export interface FillFormBlock extends Base {
  type: "fill_form";
  text: string;
  file: string;
  map: { field: string; value: string }[];
  arrows?: Arrow[];
}

export interface AiStepBlock extends Base {
  type: "ai_step";
  instructions: string;
  inputs: string[];
  arrows: Arrow[];
}

export type Block =
  | QuestionBlock
  | FieldsBlock
  | InfoBlock
  | CardBlock
  | FileBlock
  | LinkBlock
  | FillFormBlock
  | AiStepBlock;

export type BlockType = Block["type"];

export interface Constant {
  name: string;
  value: number | string;
}

export interface Table {
  name: string;
  keys: string[];
  rows: { match: string[]; value: number | string }[];
}

export type Fact = Constant | Table;

export interface Process {
  id: string;
  title: string;
  description?: string;
  examples?: string[];
  start: string;
  facts?: Fact[];
  blocks: Block[];
}

export const BLOCK_TYPES: BlockType[] = ["question", "fields", "info", "card", "file", "link", "fill_form", "ai_step"];

// The name drawn in each box, before the title: "Question: Funding".
export const TYPE_NAME: Record<BlockType, string> = {
  question: "Question",
  fields: "Fields",
  info: "Info",
  card: "Card",
  file: "File",
  link: "Link",
  fill_form: "Fill form",
  ai_step: "AI step",
};

export const ASK: BlockType[] = ["question", "fields"];
export const SHOW: BlockType[] = ["info", "card", "file", "link", "fill_form"];

// A place in the JSON: ["blocks", 3, "arrows", 0, "to"].
export type Path = (string | number)[];
