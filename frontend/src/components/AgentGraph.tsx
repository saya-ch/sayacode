import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ChevronDown,
  ChevronRight,
  Crosshair,
  Maximize2,
  Minimize2,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { Task } from "../api/types";
import { agentColor, roleLabel, statusLabel } from "../lib/format";
import shared from "../styles/shared.module.css";
import styles from "./AgentGraph.module.css";
import { useI18n } from "../i18n";

const NODE_WIDTH = 172;
const NODE_HEIGHT = 60;
const H_GAP = 56;
const V_GAP = 16;

interface AgentNodeData extends Record<string, unknown> {
  title: string;
  subtitle: string;
  status: string | null;
  color: string;
  childCount: number;
  hiddenDescendantCount: number;
  collapsed: boolean;
  isAncestor: boolean;
  isMatch: boolean;
  onToggleCollapse?: () => void;
}

type AgentNode = Node<AgentNodeData, "agent">;

export interface TreeBuildResult {
  parentOf: Map<string, string>;
  childrenOf: Map<string, string[]>;
  taskById: Map<string, Task>;
  order: string[];
}

/**
 * 构建无环的树索引：
 * - 去重重复 thread_id
 * - 缺失父节点安全挂回根节点
 * - 遇到自环或循环引用时自动断环，避免死循环
 */
export function buildSafeAgentTree(rootThreadId: string, tasks: Task[]): TreeBuildResult {
  const taskById = new Map<string, Task>();
  for (const task of tasks) {
    if (!task.thread_id || task.thread_id === rootThreadId) continue;
    if (!taskById.has(task.thread_id)) {
      taskById.set(task.thread_id, task);
    }
  }

  const knownIds = new Set<string>([rootThreadId, ...taskById.keys()]);
  const candidateParent = new Map<string, string>();
  for (const [id, task] of taskById) {
    const rawParent = task.parent_thread_id;
    if (rawParent && rawParent !== id && knownIds.has(rawParent)) {
      candidateParent.set(id, rawParent);
    } else {
      candidateParent.set(id, rootThreadId);
    }
  }

  // 检测并断开任何环，确保每个节点沿 parent 都能到达 rootThreadId。
  const parentOf = new Map<string, string>();
  for (const id of taskById.keys()) {
    const visited = new Set<string>([id]);
    let cursor = candidateParent.get(id) ?? rootThreadId;
    let safe = true;
    while (cursor !== rootThreadId) {
      if (visited.has(cursor)) {
        safe = false;
        break;
      }
      visited.add(cursor);
      const next = candidateParent.get(cursor);
      if (!next) {
        cursor = rootThreadId;
        break;
      }
      cursor = next;
    }
    parentOf.set(id, safe ? (candidateParent.get(id) ?? rootThreadId) : rootThreadId);
  }

  const childrenOf = new Map<string, string[]>();
  childrenOf.set(rootThreadId, []);
  for (const [id, parent] of parentOf) {
    const list = childrenOf.get(parent) ?? [];
    list.push(id);
    childrenOf.set(parent, list);
  }

  // 稳定 BFS 顺序。
  const order: string[] = [rootThreadId];
  const seen = new Set<string>([rootThreadId]);
  const queue = [rootThreadId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const child of childrenOf.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      order.push(child);
      queue.push(child);
    }
  }

  return { parentOf, childrenOf, taskById, order };
}

/**
 * 计算按子树占用高度排布的节点坐标，保证任意深度、任意节点数都不重叠。
 */
export function computeSubtreeLayout(
  rootThreadId: string,
  childrenOf: Map<string, string[]>,
  collapsedIds: Set<string>,
): {
  positions: Map<string, { x: number; y: number }>;
  visibleIds: Set<string>;
  hiddenCounts: Map<string, number>;
} {
  const positions = new Map<string, { x: number; y: number }>();
  const visibleIds = new Set<string>();
  const hiddenCounts = new Map<string, number>();

  const countDescendants = (id: string, stack: Set<string>): number => {
    if (stack.has(id)) return 0;
    stack.add(id);
    let total = 0;
    for (const child of childrenOf.get(id) ?? []) {
      total += 1 + countDescendants(child, stack);
    }
    stack.delete(id);
    return total;
  };

  const heightMemo = new Map<string, number>();
  const getHeight = (id: string, stack: Set<string>): number => {
    const cached = heightMemo.get(id);
    if (cached !== undefined) return cached;
    if (stack.has(id)) return 1;
    stack.add(id);
    const children = collapsedIds.has(id) ? [] : (childrenOf.get(id) ?? []);
    const total =
      children.length === 0 ? 1 : children.reduce((sum, child) => sum + getHeight(child, stack), 0);
    stack.delete(id);
    heightMemo.set(id, total);
    return total;
  };

  const place = (id: string, depth: number, startSlot: number, stack: Set<string>) => {
    if (stack.has(id)) return;
    stack.add(id);
    visibleIds.add(id);

    const isCollapsed = collapsedIds.has(id);
    const allChildren = childrenOf.get(id) ?? [];
    if (isCollapsed && allChildren.length > 0) {
      hiddenCounts.set(id, countDescendants(id, new Set()));
    }

    const children = isCollapsed ? [] : allChildren;
    const subtreeHeight = getHeight(id, new Set());
    const x = depth * (NODE_WIDTH + H_GAP);

    if (children.length === 0) {
      positions.set(id, { x, y: startSlot * (NODE_HEIGHT + V_GAP) });
    } else {
      let cursor = startSlot;
      for (const child of children) {
        const childHeight = getHeight(child, new Set());
        place(child, depth + 1, cursor, stack);
        cursor += childHeight;
      }
      const centerSlot = startSlot + (subtreeHeight - 1) / 2;
      positions.set(id, { x, y: centerSlot * (NODE_HEIGHT + V_GAP) });
    }

    stack.delete(id);
  };

  place(rootThreadId, 0, 0, new Set());
  return { positions, visibleIds, hiddenCounts };
}

function getAncestors(
  targetId: string | null,
  parentOf: Map<string, string>,
  rootThreadId: string,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!targetId) return { nodeIds, edgeIds };
  let cursor: string | undefined = targetId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    nodeIds.add(cursor);
    if (cursor === rootThreadId) break;
    const parent = parentOf.get(cursor);
    if (!parent) break;
    edgeIds.add(`${parent}->${cursor}`);
    cursor = parent;
  }
  return { nodeIds, edgeIds };
}

function AgentTile({ data, selected }: NodeProps<AgentNode>) {
  const { t } = useI18n();
  return (
    <div
      className={`${styles.tile} ${selected ? styles.selectedTile : ""} ${
        data.isAncestor ? styles.ancestorTile : ""
      } ${data.isMatch ? styles.matchTile : ""}`}
      data-status={data.status ?? undefined}
      style={{ "--agent-color": data.color } as React.CSSProperties}
      title={data.title}
    >
      <Handle type="target" position={Position.Left} className={styles.handle} />
      <span className={styles.tileAccent} />
      <span className={styles.tileContent}>
        <strong>{data.title}</strong>
        <small>
          {data.subtitle}
          {data.status && ` · ${statusLabel(data.status, t)}`}
        </small>
      </span>
      <span
        className={shared.statusDot}
        data-status={data.status ?? undefined}
        aria-hidden="true"
      />
      {data.childCount > 0 && data.onToggleCollapse && (
        <button
          type="button"
          className={`${styles.collapseBtn} nodrag nopan`}
          onClick={(event) => {
            event.stopPropagation();
            data.onToggleCollapse?.();
          }}
          aria-label={data.collapsed ? t("展开子分支") : t("折叠子分支")}
          title={
            data.collapsed
              ? t("展开 {count} 个后代节点", { count: data.hiddenDescendantCount })
              : t("折叠子分支")
          }
        >
          {data.collapsed ? (
            <>
              <ChevronRight size={12} aria-hidden="true" />
              <span>+{data.hiddenDescendantCount}</span>
            </>
          ) : (
            <ChevronDown size={12} aria-hidden="true" />
          )}
        </button>
      )}
      <Handle type="source" position={Position.Right} className={styles.handle} />
    </div>
  );
}

const nodeTypes = { agent: AgentTile };

interface AgentGraphProps {
  rootThreadId: string;
  tasks: Task[];
  rootStatus: string | null;
  selectedThreadId: string | null;
  onSelect: (threadId: string) => void;
}

export function AgentGraph({
  rootThreadId,
  rootStatus,
  tasks,
  selectedThreadId,
  onSelect,
}: AgentGraphProps) {
  const { t } = useI18n();
  const instanceRef = useRef<ReactFlowInstance<AgentNode, Edge> | null>(null);
  const fittedRootRef = useRef<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setCollapsedIds(new Set());
    setQuery("");
    setMatchIndex(0);
  }, [rootThreadId]);

  const trimmedQuery = query.trim().toLowerCase();

  const tree = useMemo(() => buildSafeAgentTree(rootThreadId, tasks), [rootThreadId, tasks]);

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedIds((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAncestors = useCallback(
    (targetId: string) => {
      const { nodeIds } = getAncestors(targetId, tree.parentOf, rootThreadId);
      setCollapsedIds((old) => {
        let changed = false;
        const next = new Set(old);
        for (const ancestorId of nodeIds) {
          if (ancestorId !== targetId && next.has(ancestorId)) {
            next.delete(ancestorId);
            changed = true;
          }
        }
        return changed ? next : old;
      });
    },
    [rootThreadId, tree.parentOf],
  );

  const matchIds = useMemo(() => {
    if (!trimmedQuery) return [];
    const matches: string[] = [];
    for (const id of tree.order) {
      if (id === rootThreadId) {
        const hay = `saya ${t("主 Agent")} ${id}`.toLowerCase();
        if (hay.includes(trimmedQuery)) matches.push(id);
        continue;
      }
      const task = tree.taskById.get(id);
      if (!task) continue;
      const hay = `${task.title} ${roleLabel(task.role, t)} ${task.role} ${id}`.toLowerCase();
      if (hay.includes(trimmedQuery)) matches.push(id);
    }
    return matches;
  }, [rootThreadId, t, tree.order, tree.taskById, trimmedQuery]);

  const ancestorPath = useMemo(
    () => getAncestors(selectedThreadId, tree.parentOf, rootThreadId),
    [rootThreadId, selectedThreadId, tree.parentOf],
  );

  const { nodes, edges, positions } = useMemo(() => {
    const layout = computeSubtreeLayout(rootThreadId, tree.childrenOf, collapsedIds);
    const matchSet = new Set(matchIds);
    const hasSelection = selectedThreadId != null && tree.order.includes(selectedThreadId);
    const allNodes: AgentNode[] = [];
    const allEdges: Edge[] = [];

    for (const id of tree.order) {
      if (!layout.visibleIds.has(id)) continue;
      const pos = layout.positions.get(id) ?? { x: 0, y: 0 };
      const childCount = (tree.childrenOf.get(id) ?? []).length;
      const isRoot = id === rootThreadId;
      const task = isRoot ? null : tree.taskById.get(id);
      const title = isRoot ? "SAYA" : task?.title || roleLabel(task?.role ?? "", t);
      const subtitle = isRoot ? t("主 Agent") : roleLabel(task?.role ?? "", t);
      const status = isRoot ? rootStatus : (task?.status ?? null);
      const color = isRoot ? "var(--agent-saya)" : agentColor(id);

      allNodes.push({
        id,
        type: "agent",
        position: pos,
        data: {
          title,
          subtitle,
          status,
          color,
          childCount,
          hiddenDescendantCount: layout.hiddenCounts.get(id) ?? 0,
          collapsed: collapsedIds.has(id),
          isAncestor: hasSelection && ancestorPath.nodeIds.has(id),
          isMatch: matchSet.has(id),
          onToggleCollapse: childCount > 0 ? () => toggleCollapse(id) : undefined,
        },
        selected: id === selectedThreadId,
      });

      if (!isRoot) {
        const parent = tree.parentOf.get(id) ?? rootThreadId;
        if (layout.visibleIds.has(parent)) {
          const edgeId = `${parent}->${id}`;
          const isAncestorEdge = hasSelection && ancestorPath.edgeIds.has(edgeId);
          allEdges.push({
            id: edgeId,
            source: parent,
            target: id,
            animated: task?.status === "running",
            style: {
              stroke: isAncestorEdge ? "var(--brand-detail)" : "var(--border-strong)",
              strokeWidth: isAncestorEdge ? 2.2 : 1.5,
              opacity: hasSelection && !isAncestorEdge ? 0.5 : 1,
            },
          });
        }
      }
    }

    return { nodes: allNodes, edges: allEdges, positions: layout.positions };
  }, [
    ancestorPath.edgeIds,
    ancestorPath.nodeIds,
    collapsedIds,
    matchIds,
    rootStatus,
    rootThreadId,
    selectedThreadId,
    t,
    toggleCollapse,
    tree.childrenOf,
    tree.order,
    tree.parentOf,
    tree.taskById,
  ]);

  // 仅在首次挂载或切换主会话时自适应视图；普通状态更新不重置用户缩放/平移。
  useEffect(() => {
    const instance = instanceRef.current;
    if (!instance) return;
    if (fittedRootRef.current === rootThreadId) return;
    fittedRootRef.current = rootThreadId;
    const frame = window.requestAnimationFrame(() => {
      instance.fitView({ padding: 0.18, maxZoom: 1 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [rootThreadId, nodes.length]);

  const focusNode = useCallback(
    (nodeId: string) => {
      expandAncestors(nodeId);
      const pos = positions.get(nodeId);
      const instance = instanceRef.current;
      if (pos && instance) {
        instance.setCenter(pos.x + NODE_WIDTH / 2, pos.y + NODE_HEIGHT / 2, {
          zoom: Math.max(instance.getZoom(), 0.9),
          duration: 220,
        });
      }
    },
    [expandAncestors, positions],
  );

  const handleResetView = useCallback(() => {
    instanceRef.current?.fitView({ padding: 0.18, maxZoom: 1, duration: 220 });
  }, []);

  const handleLocateCurrent = useCallback(() => {
    if (!selectedThreadId) return;
    if (!tree.order.includes(selectedThreadId)) return;
    focusNode(selectedThreadId);
  }, [focusNode, selectedThreadId, tree.order]);

  const handleLocateMatch = useCallback(() => {
    if (matchIds.length === 0) return;
    const target = matchIds[matchIndex % matchIds.length];
    if (target) {
      focusNode(target);
      setMatchIndex((prev) => (prev + 1) % matchIds.length);
    }
  }, [focusNode, matchIds, matchIndex]);

  useEffect(() => {
    setMatchIndex(0);
  }, [trimmedQuery]);

  return (
    <div className={styles.wrapper} data-expanded={expanded ? "true" : undefined}>
      <div className={styles.toolbar}>
        <label className={styles.searchBox}>
          <Search size={12} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleLocateMatch();
              }
            }}
            placeholder={t("按名称定位")}
            aria-label={t("按名称定位 Agent")}
          />
          {query && (
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => setQuery("")}
              aria-label={t("清除搜索")}
            >
              <X size={11} />
            </button>
          )}
        </label>
        {trimmedQuery && (
          <button
            type="button"
            className={styles.toolBtn}
            disabled={matchIds.length === 0}
            onClick={handleLocateMatch}
          >
            {matchIds.length > 0
              ? t("{current}/{total}", {
                  current: (matchIndex % matchIds.length) + 1,
                  total: matchIds.length,
                })
              : t("无匹配")}
          </button>
        )}
        <button
          type="button"
          className={styles.iconToolBtn}
          onClick={handleLocateCurrent}
          disabled={!selectedThreadId || !tree.order.includes(selectedThreadId)}
          title={t("定位当前线程")}
          aria-label={t("定位当前线程")}
        >
          <Crosshair size={13} />
        </button>
        <button
          type="button"
          className={styles.iconToolBtn}
          onClick={handleResetView}
          title={t("重置视图")}
          aria-label={t("重置视图")}
        >
          <RotateCcw size={13} />
        </button>
        <button
          type="button"
          className={styles.iconToolBtn}
          onClick={() => {
            setExpanded((value) => !value);
            window.requestAnimationFrame(() => {
              instanceRef.current?.fitView({ padding: 0.18, maxZoom: 1 });
            });
          }}
          title={expanded ? t("收起关系图") : t("放大查看")}
          aria-label={expanded ? t("收起关系图") : t("放大查看")}
        >
          {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </div>
      <div className={styles.graph} aria-label={t("Agent 委派关系图")}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onInit={(instance) => {
            instanceRef.current = instance;
            if (fittedRootRef.current !== rootThreadId) {
              fittedRootRef.current = rootThreadId;
              window.requestAnimationFrame(() => {
                instance.fitView({ padding: 0.18, maxZoom: 1 });
              });
            }
          }}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesFocusable={false}
          zoomOnScroll={expanded}
          panOnScroll={false}
          minZoom={0.2}
          maxZoom={2}
          onNodeClick={(_, node) => onSelect(node.id)}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={16} size={1} color="var(--border)" />
          <Controls showInteractive={false} position="bottom-right" />
        </ReactFlow>
      </div>
    </div>
  );
}
