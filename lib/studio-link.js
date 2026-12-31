"use strict";

/**
 * The extension's end of the link to the Studio script running inside the VS Code window.
 *
 * Out: state is published as JSON in the accessibility label of a status bar item that the overlay's
 * stylesheet hides. In: the script clicks that item, and we open an input box (also hidden) that it
 * fills with a message. See "Link to the extension" in js/gradient-randomizer.js.
 */

const crypto = require("crypto");
const vscode = require("vscode");

const PREFIX = "gradient-bridge:";
const COMMAND = "gradientThemes._studioLink";
const HELLO_TIMEOUT_MS = 20000;
const MESSAGE_TIMEOUT_MS = 3000;

class StudioLink {
  /** @param {() => object} getState extra fields to publish */
  constructor(getState, onMessage) {
    this.getState = getState;
    this.onMessage = onMessage;
    this.session = crypto.randomUUID();
    this.live = false;
    this.actions = [];
    this.nextAction = 1;
    this.item = vscode.window.createStatusBarItem("studio-link", vscode.StatusBarAlignment.Right, -10000);
    this.item.name = "Gradient Studio Link";
    this.item.text = "$(blank)";
    this.item.command = COMMAND;
    this.registration = vscode.commands.registerCommand(COMMAND, () => this.receive());
  }

  /** Publish and wait for the Studio script to answer. Without an answer, stay out of sight. */
  start() {
    this.publish();
    this.item.show();
    this.helloTimer = setTimeout(() => {
      if (!this.live) this.item.hide();
    }, HELLO_TIMEOUT_MS);
  }

  publish() {
    const state = {
      session: this.session,
      live: this.live,
      actions: this.actions,
      ...(this.live ? this.getState() : {}),
    };
    this.item.accessibilityInformation = { label: PREFIX + JSON.stringify(state), role: "none" };
  }

  /** Run a Studio action. Recent ones are resent so a fast repeat is never lost. */
  run(action) {
    this.actions = [...this.actions, [this.nextAction++, action]].slice(-12);
    this.publish();
  }

  receive() {
    if (!this.live) {
      this.live = true;
      clearTimeout(this.helloTimer);
      vscode.commands.executeCommand("setContext", "gradientThemes.studioConnected", true);
      this.publish();
      return;
    }
    const box = vscode.window.createInputBox();
    box.placeholder = PREFIX;
    box.ignoreFocusOut = true;
    const timer = setTimeout(() => box.dispose(), MESSAGE_TIMEOUT_MS);
    box.onDidChangeValue((value) => {
      let messages;
      try {
        messages = JSON.parse(value);
      } catch (_) {
        return;
      }
      clearTimeout(timer);
      box.dispose();
      if (Array.isArray(messages)) messages.forEach((message) => this.onMessage(message || {}));
    });
    box.show();
  }

  dispose() {
    clearTimeout(this.helloTimer);
    this.registration.dispose();
    this.item.dispose();
  }
}

module.exports = { StudioLink };
