import { LeftTruncate } from "@/components/ui/truncate";
import { isDesktop } from "@/lib/editor/platform";
import { genValueAttrs } from "@/lib/graph/layout";
import { toJsonPointer, toPath } from "@/lib/idgen";
import { getRawValue, hasChildren } from "@/lib/parser";
import { cn } from "@/lib/utils";
import { type SearchResult } from "@/lib/worker/stores/types";
import { useStatusStore } from "@/stores/statusStore";
import { getTree } from "@/stores/treeStore";
import SearchInput from "./SearchInput";

export default function ViewSearchInput() {
  const setRevealPosition = useStatusStore((state) => state.setRevealPosition);

  return (
    <SearchInput
      id="view-search"
      openListOnFocus
      search={(input) => window.worker?.searchInView(input, isDesktop)}
      onSelect={(item) => setRevealPosition({ treeNodeId: item.id, target: item.revealTarget, from: "search" })}
      Item={Item}
      itemHeight={48}
      placeholder={"search_json"}
      bindShortcut="F"
    />
  );
}

function Item(props: SearchResult) {
  const { revealTarget, id, label } = props;
  const node = getTree().node(id);

  if (!node) {
    return null;
  }

  const pathStr = isDesktop ? toJsonPointer(id) || "$" : ["$", ...toPath(id)].join(" > ");
  const description = isDesktop ? `${pathStr} · ${node.type}` : pathStr;
  const rawValue = isDesktop ? String(getRawValue(node) ?? "").slice(0, 120) : "";
  let className = "";

  if (revealTarget === "value") {
    const { className: cls } = genValueAttrs(node);
    className = cls;
  } else if (!hasChildren(node)) {
    className = "text-hl-key";
  }

  return (
    <div className="w-full h-12 flex flex-col justify-center">
      <div className={cn("text-sm truncate", className)}>
        {label}
        {revealTarget !== "value" && rawValue && <span className="text-muted-foreground"> · {rawValue}</span>}
      </div>
      <LeftTruncate className="text-xs text-muted-foreground" text={description} />
    </div>
  );
}
