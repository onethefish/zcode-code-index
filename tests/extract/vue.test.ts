import { beforeAll, describe, expect, it } from "vitest";
import type { FileIndexData, Position } from "../../src/extract/types.js";
import { indexSource, names } from "./harness.js";

function lineCol(source: string, token: string, occurrence = 0): Position {
  let from = 0;
  for (let i = 0; i <= occurrence; i++) {
    const at = source.indexOf(token, from);
    if (at < 0) throw new Error(`token not found: ${token} #${occurrence}`);
    if (i === occurrence) {
      const lines = source.slice(0, at).split("\n");
      return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
    }
    from = at + token.length;
  }
  throw new Error("unreachable");
}

function refsNamed(data: FileIndexData, name: string) {
  return data.refs.filter((ref) => ref.name === name);
}

const setupSample = `<template>
  <div class="card" :class="{ active: isActive }" @click="handleClick" :title="\`count \${visible}\`">
    <UserAvatar :user="user" />
    <user-badge :count="count" :label="user?.name" />
    <el-button v-if="visible" @click.stop="save(user)">{{ formatLabel(user.name) }}</el-button>
    <li v-for="(row, index) in rows" :key="row.id" @click="select(row, index)">
      {{ row.title }}
    </li>
    <template #default="{ slotProp }">
      {{ slotProp }}
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import UserAvatar from './UserAvatar.vue';
import UserBadge from './UserBadge.vue';
import { useRows } from './composables';
const props = defineProps<{ title: string; count?: number }>();
const emit = defineEmits<{ (e: 'save', value: string): void }>();
const user = ref({ name: 'a' });
const visible = ref(true);
const isActive = ref(false);
const active = false;
const rows = useRows();
/** Clicks the card. */
function handleClick() { emit('save', user.value.name); }
const formatLabel = (value: string) => value.trim();
const save = (value: string) => emit('save', value);
const select = (row: { id: number }, index: number) => { rows.value[index] = row; };
</script>
`;

describe("vue extractor: script blocks and component symbols", () => {
  let data: FileIndexData;

  beforeAll(async () => {
    data = await indexSource("src/components/UserCard.vue", setupSample);
  });

  it("uses the vue language id and synthesizes a component symbol", () => {
    expect(data.lang).toBe("vue");
    expect(data.package).toBe("");
    const component = data.symbols.find((symbol) => symbol.name === "UserCard")!;
    expect(component.kind).toBe("object");
    expect(component.container).toBe("");
    expect(component.qualifiedName).toBe("UserCard");
    expect(component.signature).toBe("component UserCard");
    expect(component.range.start).toEqual({ line: 1, column: 1 });
  });

  it("indexes script setup declarations under the component container", () => {
    expect(names(data, "function").sort()).toEqual(
      ["UserCard.handleClick", "UserCard.formatLabel", "UserCard.save", "UserCard.select"].sort(),
    );
    expect(names(data, "constant").sort()).toEqual(
      ["UserCard.active", "UserCard.emit", "UserCard.isActive", "UserCard.props", "UserCard.rows", "UserCard.user", "UserCard.visible"].sort(),
    );
    expect(names(data, "property").sort()).toEqual(["UserCard.count", "UserCard.title"].sort());
    expect(names(data, "object")).toEqual(["UserCard"]);

    const click = data.symbols.find((symbol) => symbol.name === "handleClick")!;
    expect(click.container).toBe("UserCard");
    expect(click.signature).toBe("function handleClick()");
    expect(click.doc).toBe("Clicks the card.");
    expect(click.range.start.line).toBe(lineCol(setupSample, "function handleClick").line);
    expect(click.range.start.column).toBe(lineCol(setupSample, "function handleClick").column);
  });

  it("keeps script references aligned with the original SFC lines", () => {
    const emitCall = refsNamed(data, "emit").find((ref) => ref.kind === "call" && ref.range.start.line === lineCol(setupSample, "emit('save', user.value.name)").line)!;
    expect(emitCall).toBeDefined();
    expect(emitCall.container).toBe("UserCard.handleClick");
    expect(emitCall.range.start).toEqual(lineCol(setupSample, "emit('save', user.value.name)", 0));

    const useRowsCall = refsNamed(data, "useRows").find((ref) => ref.kind === "call")!;
    expect(useRowsCall.container).toBe("UserCard");
    expect(useRowsCall.range.start).toEqual(lineCol(setupSample, "useRows()"));

    const userRef = refsNamed(data, "user").find((ref) => ref.kind === "value" && ref.container === "UserCard.handleClick")!;
    expect(userRef).toBeDefined();
  });

  it("records imports from script blocks", () => {
    expect(data.imports.map((imp) => [imp.module, imp.items])).toContainEqual(["./UserAvatar.vue", ["UserAvatar"]]);
    expect(data.imports.map((imp) => imp.module)).toContainEqual("./composables");
  });
});

describe("vue extractor: template references", () => {
  let data: FileIndexData;

  beforeAll(async () => {
    data = await indexSource("src/components/UserCard.vue", setupSample);
  });

  it("records PascalCase, kebab-case and self-referencing component tags", () => {
    const avatar = refsNamed(data, "UserAvatar").find((ref) => ref.kind === "value")!;
    expect(avatar.range.start).toEqual(lineCol(setupSample, "UserAvatar", 0));
    expect(avatar.container).toBe("UserCard");

    const badge = refsNamed(data, "UserBadge").find((ref) => ref.kind === "value")!;
    expect(badge.range.start).toEqual(lineCol(setupSample, "user-badge"));
    expect(badge.range.end.column - badge.range.start.column).toBe("user-badge".length);

    // el-button is neither imported nor declared, so the candidate filter drops it.
    expect(refsNamed(data, "ElButton")).toEqual([]);
  });

  it("scans event handlers, bindings, interpolations and template literals", () => {
    const handler = refsNamed(data, "handleClick").find((ref) => ref.kind === "call")!;
    expect(handler.range.start).toEqual(lineCol(setupSample, "handleClick", 0));
    expect(handler.container).toBe("UserCard");

    const visibleRefs = refsNamed(data, "visible").filter((ref) => ref.kind === "value");
    expect(visibleRefs.map((ref) => ref.range.start)).toEqual([
      lineCol(setupSample, "visible", 0),
      lineCol(setupSample, "visible", 1),
    ]);

    const isActive = refsNamed(data, "isActive")[0]!;
    expect(isActive.kind).toBe("value");
    expect(isActive.range.start).toEqual(lineCol(setupSample, "isActive", 0));

    const save = refsNamed(data, "save").find((ref) => ref.kind === "call")!;
    expect(save.range.start).toEqual(lineCol(setupSample, 'save(user)'));

    const formatLabel = refsNamed(data, "formatLabel").find((ref) => ref.kind === "call")!;
    expect(formatLabel.range.start).toEqual(lineCol(setupSample, "formatLabel(user.name)"));

    const labelBinding = refsNamed(data, "user").find((ref) => ref.range.start.line === lineCol(setupSample, ':label="user?.name"').line)!;
    expect(labelBinding.range.start).toEqual(lineCol(setupSample, "user?.name"));
    expect(refsNamed(data, "name")).toEqual([]);
    const countAttr = lineCol(setupSample, ':count="count"');
    expect(refsNamed(data, "count").map((ref) => ref.range.start)).toEqual([{ line: countAttr.line, column: countAttr.column + ':count="'.length }]);
  });

  it("skips object-literal keys even when the script declares that name", () => {
    expect(data.symbols.some((symbol) => symbol.name === "active")).toBe(true);
    expect(refsNamed(data, "active")).toEqual([]);
  });

  it("handles v-for and v-slot scopes without emitting local bindings", () => {
    const rows = refsNamed(data, "rows").filter((ref) => ref.range.start.line === lineCol(setupSample, "v-for").line);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("value");
    expect(rows[0]!.range.start).toEqual(lineCol(setupSample, "rows", 0));

    const select = refsNamed(data, "select").find((ref) => ref.kind === "call")!;
    expect(select.range.start).toEqual(lineCol(setupSample, "select(row, index)"));
    expect(refsNamed(data, "row")).toEqual([]);
    expect(refsNamed(data, "index")).toEqual([]);
    expect(refsNamed(data, "slotProp")).toEqual([]);
  });
});

describe("vue extractor: two script blocks, TSX, filename names and CRLF", () => {
  it("indexes both script blocks and options metadata", async () => {
    const source = `<script lang="ts">
export default { name: 'DualBlock', methods: { go() {} } };
</script>
<script setup lang="ts">
const value = 1;
</script>
<template><div @click="go">{{ value }}</div></template>
`;
    const data = await indexSource("src/DualBlock.vue", source);
    expect(names(data, "object")).toEqual(["DualBlock"]);
    expect(names(data, "method")).toEqual(["DualBlock.go"]);
    expect(names(data, "constant")).toEqual(["DualBlock.value"]);
    const goAttr = lineCol(source, '@click="go"');
    expect(refsNamed(data, "go").find((ref) => ref.kind === "call")!.range.start).toEqual({ line: goAttr.line, column: goAttr.column + '@click="'.length });
    expect(refsNamed(data, "value").filter((ref) => ref.kind === "value").map((ref) => ref.range.start)).toContainEqual(lineCol(source, "value }}"));
  });

  it("uses the tsx grammar for lang=\"tsx\" scripts", async () => {
    const source = `<template>
  <div @click="toggle">{{ count }}</div>
</template>
<script lang="tsx">
const count = 0;
const toggle = () => <span>{count}</span>;
</script>
`;
    const data = await indexSource("src/App.vue", source);
    expect(data.lang).toBe("vue");
    expect(data.symbols.some((symbol) => symbol.name === "App" && symbol.kind === "object")).toBe(true);
    expect(names(data, "function")).toEqual(["App.toggle"]);
    expect(refsNamed(data, "toggle").find((ref) => ref.kind === "call")!.range.start).toEqual(lineCol(source, "toggle", 0));
  });

  it("derives the component name from index.vue's parent folder", async () => {
    const data = await indexSource("src/components/UserProfile/index.vue", "<template><div /></template>\n");
    expect(names(data, "object")).toEqual(["UserProfile"]);
  });

  it("keeps an existing top-level declaration as the component symbol", async () => {
    const data = await indexSource("src/Widget.vue", "<script lang=\"ts\">\nexport default class Widget { run() {} }\n</script>\n");
    expect(names(data, "class")).toEqual(["Widget"]);
    expect(names(data, "method")).toEqual(["Widget.run"]);
    expect(data.symbols.filter((symbol) => symbol.name === "Widget")).toHaveLength(1);
  });

  it("aligns positions when the file uses CRLF line endings", async () => {
    const source = [
      "<template>",
      '  <div @click="go">{{ msg }}</div>',
      "</template>",
      '<script setup lang="ts">',
      "const msg = 'hi';",
      "const go = () => {};",
      "</script>",
      "",
    ].join("\r\n");
    const data = await indexSource("src/Crlf.vue", source);
    const msg = data.symbols.find((symbol) => symbol.name === "msg")!;
    expect(msg.kind).toBe("constant");
    expect(msg.range.start).toEqual({ line: 5, column: 7 });
    expect(names(data, "function")).toEqual(["Crlf.go"]);
    const goRef = refsNamed(data, "go").find((ref) => ref.kind === "call")!;
    expect(goRef.range.start).toEqual({ line: 2, column: 16 });
    const msgRef = refsNamed(data, "msg").find((ref) => ref.kind === "value" && ref.range.start.line === 2)!;
    expect(msgRef.range.start).toEqual({ line: 2, column: 23 });
  });

  it("survives malformed SFC input", async () => {
    const broken = await indexSource("src/Broken.vue", "<template><div @click=\"open");
    expect(broken.lang).toBe("vue");
    const brokenScript = await indexSource("src/Broken2.vue", "<template>{{ oops }}</template><script setup>const x = = ;</script>");
    expect(brokenScript.lang).toBe("vue");
  });
});

describe("vue extractor: Options API", () => {
  const optionsSample = `<template>
  <div>
    <button @click="handleClick">{{ count }}</button>
    <span>{{ double }}</span>
    <ChildComp :title="title" />
  </div>
</template>
<script lang="ts">
import ChildComp from './ChildComp.vue';
export default defineComponent({
  name: 'OptionsCard',
  components: { ChildComp },
  props: ['title', 'sub-title'],
  data() {
    return { count: 0, open: true };
  },
  computed: {
    double() { return this.count * 2; },
  },
  methods: {
    handleClick(e) {
      this.save(e);
      helper();
    },
    save: function (value) { return value; },
  },
});
</script>
`;

  let data: FileIndexData;

  beforeAll(async () => {
    data = await indexSource("src/OptionsCard.vue", optionsSample);
  });

  it("records component name, props, data, computed and methods", () => {
    expect(names(data, "object")).toEqual(["OptionsCard"]);
    expect(names(data, "property").sort()).toEqual(["OptionsCard.count", "OptionsCard.double", "OptionsCard.open", "OptionsCard.sub-title", "OptionsCard.title"].sort());
    expect(names(data, "method").sort()).toEqual(["OptionsCard.handleClick", "OptionsCard.save"].sort());
    const click = data.symbols.find((symbol) => symbol.name === "handleClick")!;
    expect(click.container).toBe("OptionsCard");
    expect(click.signature).toBe("handleClick(e)");
  });

  it("attributes calls inside methods and resolves template bindings", () => {
    const save = refsNamed(data, "save").find((ref) => ref.kind === "call")!;
    expect(save.container).toBe("OptionsCard.handleClick");
    expect(save.receiver).toBe("this");
    const helper = refsNamed(data, "helper").find((ref) => ref.kind === "call")!;
    expect(helper.container).toBe("OptionsCard.handleClick");

    expect(refsNamed(data, "handleClick").find((ref) => ref.kind === "call")!.range.start).toEqual(lineCol(optionsSample, "handleClick", 0));
    expect(refsNamed(data, "count").map((ref) => ref.range.start)).toContainEqual(lineCol(optionsSample, "count }}"));
    expect(refsNamed(data, "double").map((ref) => ref.range.start)).toContainEqual(lineCol(optionsSample, "double }}"));
    const titleBinding = lineCol(optionsSample, ':title="title"');
    expect(refsNamed(data, "title").map((ref) => ref.range.start)).toContainEqual({ line: titleBinding.line, column: lineCol(optionsSample, '"title"').column + 1 });
    const childTag = lineCol(optionsSample, "<ChildComp");
    expect(refsNamed(data, "ChildComp").filter((ref) => ref.kind === "value").map((ref) => ref.range.start)).toContainEqual({ line: childTag.line, column: childTag.column + 1 });
  });

  it("handles data arrows, object props and setup returns", async () => {
    const source = `<script lang="ts">
export default {
  props: { foo: String },
  data: () => ({ ready: false, inc: () => 1 }),
  setup() {
    return { local: 1, helper: () => 2 };
  },
};
</script>
`;
    const result = await indexSource("src/OptionsVariants.vue", source);
    expect(names(result, "object")).toEqual(["OptionsVariants"]);
    expect(names(result, "property").sort()).toEqual(["OptionsVariants.foo", "OptionsVariants.local", "OptionsVariants.ready"].sort());
    expect(names(result, "method").sort()).toEqual(["OptionsVariants.helper", "OptionsVariants.inc"].sort());
  });
});

describe("vue extractor: compiler macros", () => {
  it("indexes defineProps type members and defineOptions name", async () => {
    const source = `<script setup lang="ts">
defineOptions({ name: 'CustomWidget' });
const props = withDefaults(defineProps<{ label?: string; size: number }>(), { size: 1 });
</script>
<template><div>{{ label }} {{ size }}</div></template>
`;
    const data = await indexSource("src/MacroCard.vue", source);
    expect(names(data, "object")).toEqual(["CustomWidget"]);
    expect(names(data, "property").sort()).toEqual(["CustomWidget.label", "CustomWidget.size"].sort());
    expect(refsNamed(data, "label").map((ref) => ref.kind)).toEqual(["value"]);
    expect(refsNamed(data, "size").map((ref) => ref.kind)).toEqual(["value"]);
  });

  it("indexes array and object defineProps declarations", async () => {
    const arrayProps = await indexSource(
      "src/ArrayProps.vue",
      `<script setup lang="ts">\nconst p = defineProps(['alpha', 'beta']);\n</script>\n<template>{{ alpha }} {{ beta }}</template>\n`,
    );
    expect(names(arrayProps, "property").sort()).toEqual(["ArrayProps.alpha", "ArrayProps.beta"].sort());

    const objectProps = await indexSource(
      "src/ObjectProps.vue",
      `<script setup lang="ts">\nconst p = defineProps({ alpha: String, beta: { type: Number, required: true } });\n</script>\n`,
    );
    expect(names(objectProps, "property").sort()).toEqual(["ObjectProps.alpha", "ObjectProps.beta"].sort());
  });

  it("resolves local interface and type alias props", async () => {
    const interfaceProps = await indexSource(
      "src/InterfaceProps.vue",
      `<script setup lang="ts">\ninterface CardProps { title: string; count?: number }\nconst p = defineProps<CardProps>();\n</script>\n<template>{{ title }} {{ count }}</template>\n`,
    );
    expect(names(interfaceProps, "property").sort()).toEqual(["InterfaceProps.count", "InterfaceProps.title"].sort());
    expect(refsNamed(interfaceProps, "title").map((ref) => ref.kind)).toEqual(["value"]);
    expect(refsNamed(interfaceProps, "count").map((ref) => ref.kind)).toEqual(["value"]);

    const aliasProps = await indexSource(
      "src/AliasProps.vue",
      `<script setup lang="ts">\ntype Extra = { badge: string };\nconst p = defineProps<Extra>();\n</script>\n<template>{{ badge }}</template>\n`,
    );
    expect(names(aliasProps, "property")).toEqual(["AliasProps.badge"]);
    expect(refsNamed(aliasProps, "badge").map((ref) => ref.kind)).toEqual(["value"]);
  });
});
