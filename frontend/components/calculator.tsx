"use client";

import { useMemo, useState } from "react";
import c from "./calculator.module.css";

type AngleMode = "deg" | "rad";

class CalculatorError extends Error {}

function tokenize(input: string) {
  const tokens: string[] = [];
  let index = 0;
  while (index < input.length) {
    const rest = input.slice(index);
    const whitespace = rest.match(/^\s+/);
    if (whitespace) {
      index += whitespace[0].length;
      continue;
    }
    const number = rest.match(/^(?:\d+\.?\d*|\.\d+)/);
    if (number) {
      tokens.push(number[0]);
      index += number[0].length;
      continue;
    }
    const name = rest.match(/^[a-zA-Z]+/);
    if (name) {
      tokens.push(name[0].toLowerCase());
      index += name[0].length;
      continue;
    }
    const char = input[index];
    if ("+-*/^()!%".includes(char)) {
      tokens.push(char);
      index += 1;
      continue;
    }
    throw new CalculatorError("Invalid character");
  }
  return tokens;
}

function evaluate(input: string, angleMode: AngleMode) {
  const tokens = tokenize(input);
  let position = 0;

  const peek = () => tokens[position];
  const consume = (expected?: string) => {
    const token = tokens[position];
    if (expected && token !== expected) throw new CalculatorError("Expected " + expected);
    position += 1;
    return token;
  };

  const toRadians = (value: number) => (angleMode === "deg" ? (value * Math.PI) / 180 : value);
  const fromRadians = (value: number) => (angleMode === "deg" ? (value * 180) / Math.PI : value);

  function expression(): number {
    let value = term();
    while (peek() === "+" || peek() === "-") {
      const operator = consume();
      const right = term();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }

  function term(): number {
    let value = factor();
    while (peek() === "*" || peek() === "/") {
      const operator = consume();
      const right = factor();
      if (operator === "/" && right === 0) throw new CalculatorError("Cannot divide by zero");
      value = operator === "*" ? value * right : value / right;
    }
    return value;
  }

  function factor(): number {
    const base = unary();
    if (peek() === "^") {
      consume("^");
      return Math.pow(base, factor());
    }
    return base;
  }

  function unary(): number {
    if (peek() === "+") {
      consume("+");
      return unary();
    }
    if (peek() === "-") {
      consume("-");
      return -unary();
    }
    return postfix();
  }

  function postfix(): number {
    let value = primary();
    for (;;) {
      if (peek() === "!") {
        consume("!");
        value = factorial(value);
      } else if (peek() === "%") {
        consume("%");
        value = value / 100;
      } else {
        return value;
      }
    }
  }

  function factorial(value: number): number {
    if (value < 0 || !Number.isInteger(value)) throw new CalculatorError("Factorial needs a whole number");
    if (value > 170) throw new CalculatorError("Number too large");
    let result = 1;
    for (let index = 2; index <= value; index += 1) result *= index;
    return result;
  }

  function primary(): number {
    const token = peek();
    if (!token) throw new CalculatorError("Incomplete expression");
    if (token === "(") {
      consume("(");
      const value = expression();
      consume(")");
      return value;
    }
    if (/^(?:\d+\.?\d*|\.\d+)$/.test(token)) {
      consume();
      return Number(token);
    }
    if (token === "pi") {
      consume();
      return Math.PI;
    }
    if (token === "e") {
      consume();
      return Math.E;
    }
    if (["sin", "cos", "tan", "asin", "acos", "atan", "log", "ln", "sqrt", "abs", "exp"].includes(token)) {
      consume();
      consume("(");
      const value = expression();
      consume(")");
      switch (token) {
        case "sin":
          return Math.sin(toRadians(value));
        case "cos":
          return Math.cos(toRadians(value));
        case "tan":
          return Math.tan(toRadians(value));
        case "asin":
          return fromRadians(Math.asin(value));
        case "acos":
          return fromRadians(Math.acos(value));
        case "atan":
          return fromRadians(Math.atan(value));
        case "log":
          return Math.log10(value);
        case "ln":
          return Math.log(value);
        case "sqrt":
          if (value < 0) throw new CalculatorError("Cannot take the square root of a negative number");
          return Math.sqrt(value);
        case "abs":
          return Math.abs(value);
        case "exp":
          return Math.exp(value);
        default:
          throw new CalculatorError("Unknown function");
      }
    }
    throw new CalculatorError("Unexpected " + token);
  }

  const result = expression();
  if (position !== tokens.length) throw new CalculatorError("Check the expression");
  return result;
}

function formatResult(value: number) {
  if (!Number.isFinite(value)) return "Error";
  const rounded = Math.round(value * 1e10) / 1e10;
  return String(rounded);
}

export default function Calculator({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [expression, setExpression] = useState("");
  const [result, setResult] = useState("0");
  const [angleMode, setAngleMode] = useState<AngleMode>("deg");
  const [second, setSecond] = useState(false);
  const [error, setError] = useState("");

  const trigLabels = useMemo(
    () =>
      second
        ? [
            ["asin", "sin⁻¹"],
            ["acos", "cos⁻¹"],
            ["atan", "tan⁻¹"],
          ]
        : [
            ["sin", "sin"],
            ["cos", "cos"],
            ["tan", "tan"],
          ],
    [second]
  );

  if (!open) return null;

  const insert = (text: string) => {
    setError("");
    setExpression((current) => current + text);
  };

  const clear = () => {
    setExpression("");
    setResult("0");
    setError("");
  };

  const backspace = () => {
    setError("");
    setExpression((current) => current.slice(0, -1));
  };

  const equals = () => {
    if (!expression.trim()) return;
    try {
      const value = evaluate(expression, angleMode);
      const formatted = formatResult(value);
      setResult(formatted);
      setError(formatted === "Error" ? "Check the expression" : "");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Check the expression");
    }
  };

  const keys: Array<{ label: string; onClick: () => void; tone?: string }> = [
    { label: second ? "2nd ✓" : "2nd", onClick: () => setSecond((value) => !value), tone: "soft" },
    { label: angleMode === "deg" ? "DEG" : "RAD", onClick: () => setAngleMode((value) => (value === "deg" ? "rad" : "deg")), tone: "soft" },
    { label: "C", onClick: clear, tone: "danger" },
    { label: "⌫", onClick: backspace, tone: "soft" },
    ...trigLabels.map(([token, label]) => ({ label, onClick: () => insert(token + "(") })),
    { label: "log", onClick: () => insert("log(") },
    { label: "ln", onClick: () => insert("ln(") },
    { label: "x²", onClick: () => insert("^2") },
    { label: "xʸ", onClick: () => insert("^") },
    { label: "√", onClick: () => insert("sqrt(") },
    { label: "π", onClick: () => insert("pi") },
    { label: "e", onClick: () => insert("e") },
    { label: "(", onClick: () => insert("(") },
    { label: ")", onClick: () => insert(")") },
    { label: "n!", onClick: () => insert("!") },
    { label: "%", onClick: () => insert("%") },
    { label: "7", onClick: () => insert("7"), tone: "number" },
    { label: "8", onClick: () => insert("8"), tone: "number" },
    { label: "9", onClick: () => insert("9"), tone: "number" },
    { label: "÷", onClick: () => insert("/"), tone: "operator" },
    { label: "4", onClick: () => insert("4"), tone: "number" },
    { label: "5", onClick: () => insert("5"), tone: "number" },
    { label: "6", onClick: () => insert("6"), tone: "number" },
    { label: "×", onClick: () => insert("*"), tone: "operator" },
    { label: "1", onClick: () => insert("1"), tone: "number" },
    { label: "2", onClick: () => insert("2"), tone: "number" },
    { label: "3", onClick: () => insert("3"), tone: "number" },
    { label: "−", onClick: () => insert("-"), tone: "operator" },
    { label: "0", onClick: () => insert("0"), tone: "number" },
    { label: ".", onClick: () => insert("."), tone: "number" },
    { label: "=", onClick: equals, tone: "equals" },
    { label: "+", onClick: () => insert("+"), tone: "operator" },
  ];

  return (
    <div className={c.panel} role="dialog" aria-label="Calculator" aria-modal="false">
      <div className={c.head}>
        <span className={c.title}>
          <span className={`${c.icon} material-symbols-outlined`} aria-hidden="true">calculate</span>
          Calculator
        </span>
        <button type="button" className={c.close} onClick={onClose} aria-label="Close calculator">✕</button>
      </div>
      <div className={c.display} aria-live="polite">
        <div className={c.expression}>{expression || "0"}</div>
        <div className={c.result}>{error || result}</div>
      </div>
      <div className={c.grid}>
        {keys.map((key, index) => (
          <button
            key={`${key.label}-${index}`}
            type="button"
            className={`${c.key} ${key.tone ? c[key.tone] : ""}`}
            onClick={key.onClick}
          >
            {key.label}
          </button>
        ))}
      </div>
      <p className={c.hint}>A-level functions: trig with DEG/RAD, inverse trig, logs, powers, roots, factorial and percentages.</p>
    </div>
  );
}
