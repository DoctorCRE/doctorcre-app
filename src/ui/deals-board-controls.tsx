"use client";

import type { CheckedState } from "@ui-sdk/core/checkbox";
import { createPopoverController } from "@ui-sdk/core/popover";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@ui-sdk/react/field";
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Separator } from "@ui-sdk/react/separator";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

export type DealOwnerOption = { readonly value: string; readonly label: string };
export type DealViewMode = "board" | "list" | "timeline" | "closed" | "lost";
export type DealListGroup = "phase" | "owner" | "market" | "client";
export type DealListColumn = "critical" | "step-date" | "market" | "activity";

export type DealsBoardControlsState = {
  readonly owners: readonly DealOwnerOption[];
  readonly owner: string;
  readonly view: DealViewMode;
  readonly timelineEnabled: boolean;
  readonly parkedVisible: boolean;
  readonly parkedOpen: boolean;
  readonly listOptionsVisible: boolean;
  readonly groupBy: DealListGroup;
  readonly columns: readonly DealListColumn[];
};

export type DealsBoardControlsHandlers = {
  readonly onOwnerChange: (owner: string) => void;
  readonly onViewChange: (view: DealViewMode) => void;
  readonly onParkedToggle: (open: boolean) => void;
  readonly onGroupByChange: (groupBy: DealListGroup) => void;
  readonly onColumnChange: (column: DealListColumn, checked: boolean) => void;
};

export type DealsBoardControlsHandle = {
  readonly update: (state: DealsBoardControlsState) => void;
  readonly unmount: () => void;
};

const DEAL_VIEWS: readonly {
  readonly value: DealViewMode;
  readonly id: string;
  readonly label: string;
  readonly controls?: string;
}[] = [
  { value: "board", id: "boardView", label: "Board" },
  { value: "list", id: "listView", label: "List" },
  { value: "timeline", id: "timelineView", label: "Timeline", controls: "boardTimeline" },
  { value: "closed", id: "closedView", label: "Closed deals", controls: "closedDealsView" },
  { value: "lost", id: "lostView", label: "Lost deals", controls: "closedDealsView" },
];

const GROUP_OPTIONS: readonly { readonly value: DealListGroup; readonly label: string }[] = [
  { value: "phase", label: "Phase" },
  { value: "owner", label: "Owner" },
  { value: "market", label: "Market" },
  { value: "client", label: "Client" },
];

const COLUMN_OPTIONS: readonly { readonly value: DealListColumn; readonly label: string }[] = [
  { value: "critical", label: "Next critical date" },
  { value: "step-date", label: "Next step date" },
  { value: "market", label: "Market" },
  { value: "activity", label: "Last activity" },
];

function isDealViewMode(value: string | undefined): value is DealViewMode {
  return value === "board" || value === "list" || value === "timeline" || value === "closed" || value === "lost";
}

function isDealListGroup(value: string): value is DealListGroup {
  return value === "phase" || value === "owner" || value === "market" || value === "client";
}

function DealsBoardControls({
  state,
  handlers,
  portalContainer,
}: {
  readonly state: DealsBoardControlsState;
  readonly handlers: DealsBoardControlsHandlers;
  readonly portalContainer: HTMLElement;
}) {
  const [optionsPopover] = useState(() => createPopoverController());

  useEffect(() => {
    if (!state.listOptionsVisible) optionsPopover.close();
  }, [state.listOptionsVisible, optionsPopover]);

  return (
    <>
      <ToggleGroup
        id="boardChips"
        className="chip-bar"
        aria-label="Deal owner"
        deselectable={false}
        value={[state.owner]}
        onValueChange={([next]) => {
          if (next && next !== state.owner) handlers.onOwnerChange(next);
        }}
      >
        {state.owners.map((entry) => (
          <Toggle
            key={entry.value}
            value={entry.value}
            className="chip"
            data-filter={entry.value}
            onClick={(event) => {
              // Re-clicking the active owner filter triggers a board repaint without stealing focus.
              if (entry.value === state.owner) {
                event.preventDefault();
                handlers.onOwnerChange(entry.value);
              }
            }}
          >
            {entry.label}
          </Toggle>
        ))}
      </ToggleGroup>

      <fieldset className="chip-bar deals-view-fieldset" aria-label="Deal view">
        <ToggleGroup
          className="deals-view-toggles"
          aria-label="View mode"
          deselectable={false}
          value={[state.view]}
          onValueChange={([next]) => {
            if (isDealViewMode(next) && next !== state.view) handlers.onViewChange(next);
          }}
        >
          {DEAL_VIEWS.map((item) => {
            const hidden = item.value === "timeline" && !state.timelineEnabled;
            return (
              <Toggle
                key={item.value}
                id={item.id}
                value={item.value}
                className="chip"
                aria-controls={item.controls}
                hidden={hidden}
              >
                {item.label}
              </Toggle>
            );
          })}
        </ToggleGroup>
        <Toggle
          id="parkedToggle"
          className="chip"
          pressed={state.parkedOpen}
          onPressedChange={handlers.onParkedToggle}
          hidden={!state.parkedVisible}
        >
          Parked
        </Toggle>
      </fieldset>

      <Popover controller={optionsPopover}>
        <PopoverTrigger id="dealListOptionsOpen" className="chip" hidden={!state.listOptionsVisible}>
          List options
        </PopoverTrigger>
        <PopoverContent
          id="dealListOptions"
          container={portalContainer}
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
        >
          <div className="deals-popover-header">
            <PopoverTitle>List options</PopoverTitle>
            <PopoverClose aria-label="Close list options">×</PopoverClose>
          </div>
          <Field>
            <FieldLabel htmlFor="dealListGroup">Group by</FieldLabel>
            <select
              id="dealListGroup"
              className="deals-list-select"
              value={state.groupBy}
              onChange={(event) => {
                if (isDealListGroup(event.currentTarget.value)) {
                  handlers.onGroupByChange(event.currentTarget.value);
                }
              }}
            >
              {GROUP_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Separator />
          <FieldSet>
            <FieldLegend>Columns</FieldLegend>
            {COLUMN_OPTIONS.map((column) => (
              <Field key={column.value} className="deals-checkbox-field">
                <Checkbox
                  value={column.value}
                  checked={state.columns.includes(column.value)}
                  onCheckedChange={(checked: CheckedState) => {
                    handlers.onColumnChange(column.value, checked === true);
                  }}
                >
                  <CheckboxIndicator>
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                    </svg>
                  </CheckboxIndicator>
                </Checkbox>
                <FieldLabel>{column.label}</FieldLabel>
              </Field>
            ))}
          </FieldSet>
        </PopoverContent>
      </Popover>
    </>
  );
}

export function mountDealsBoardControls(
  host: HTMLElement,
  initialState: DealsBoardControlsState,
  handlers: DealsBoardControlsHandlers,
): DealsBoardControlsHandle {
  const root = createRoot(host);
  const portalContainer = host.ownerDocument.body;
  const render = (state: DealsBoardControlsState) => {
    root.render(<DealsBoardControls state={state} handlers={handlers} portalContainer={portalContainer} />);
  };
  render(initialState);
  return {
    update: render,
    unmount: () => root.unmount(),
  };
}
