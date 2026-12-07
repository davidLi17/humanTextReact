import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import SmartInput from "../../entrypoints/popup/components/SmartInput";

afterEach(cleanup);

test("history suggestions stay in place until the adjacent checkbox click completes", () => {
  function Fixture() {
    const [value, setValue] = useState("");
    const [checked, setChecked] = useState(false);
    return <>
      <SmartInput value={value} onChange={setValue} history={[
        { original: "重开弹窗也联网", translated: "测试解释", timestamp: 1 },
      ]} />
      <label><input type="checkbox" checked={checked}
        onChange={(event) => setChecked(event.target.checked)} />划词时联网查证</label>
    </>;
  }

  render(<Fixture />);
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "重开弹窗也联网" } });
  expect(screen.getByText("Tab 补全")).toBeTruthy();
  const toggle = screen.getByRole("checkbox", { name: "划词时联网查证" }) as HTMLInputElement;
  fireEvent.mouseDown(toggle);
  // The list is in normal layout flow. Removing it before pointer release
  // moves the checkbox away from the pointer and drops the intended click.
  expect(screen.getByText("Tab 补全")).toBeTruthy();
  fireEvent.mouseUp(toggle);
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  expect(screen.queryByText("Tab 补全")).toBeNull();
});
