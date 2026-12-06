import { DO, DONT, IAC, MAX_SUBNEGOTIATION, SB, SE, WILL, WONT } from "./constants.js";

export type NegotiationVerb = typeof WILL | typeof WONT | typeof DO | typeof DONT;
export type TelnetEvent =
  | { kind: "data"; bytes: Uint8Array }
  | { kind: "command"; command: number }
  | { kind: "negotiate"; verb: NegotiationVerb; option: number }
  | { kind: "subnegotiation"; option: number; data: Uint8Array };

type State =
  | { name: "data" }
  | { name: "iac" }
  | { name: "verb"; verb: NegotiationVerb }
  | { name: "sbOption" }
  | { name: "sbData"; option: number }
  | { name: "sbIac"; option: number };

function isVerb(byte: number): byte is NegotiationVerb {
  return byte === WILL || byte === WONT || byte === DO || byte === DONT;
}

export class TelnetParser {
  private state: State = { name: "data" };
  private sbBuffer: number[] = [];
  private sbDropped = false;

  push(chunk: Uint8Array): TelnetEvent[] {
    const events: TelnetEvent[] = [];
    let run: number[] = [];
    const flush = (): void => {
      if (run.length > 0) {
        events.push({ kind: "data", bytes: Uint8Array.from(run) });
        run = [];
      }
    };
    const afterIac = (byte: number): void => {
      if (byte === IAC) {
        run.push(IAC);
        this.state = { name: "data" };
      } else if (isVerb(byte)) {
        flush();
        this.state = { name: "verb", verb: byte };
      } else if (byte === SB) {
        flush();
        this.resetSubnegotiation();
        this.state = { name: "sbOption" };
      } else {
        flush();
        events.push({ kind: "command", command: byte });
        this.state = { name: "data" };
      }
    };

    for (const byte of chunk) {
      const state = this.state;
      switch (state.name) {
        case "data":
          if (byte === IAC) this.state = { name: "iac" };
          else run.push(byte);
          break;
        case "iac":
          afterIac(byte);
          break;
        case "verb":
          events.push({ kind: "negotiate", verb: state.verb, option: byte });
          this.state = { name: "data" };
          break;
        case "sbOption":
          this.state = { name: "sbData", option: byte };
          break;
        case "sbData":
          if (byte === IAC) this.state = { name: "sbIac", option: state.option };
          else this.addSubnegotiationByte(byte);
          break;
        case "sbIac":
          if (byte === IAC) {
            this.addSubnegotiationByte(IAC);
            this.state = { name: "sbData", option: state.option };
          } else if (byte === SE) {
            if (!this.sbDropped) {
              events.push({ kind: "subnegotiation", option: state.option, data: Uint8Array.from(this.sbBuffer) });
            }
            this.resetSubnegotiation();
            this.state = { name: "data" };
          } else {
            this.resetSubnegotiation();
            afterIac(byte);
          }
          break;
      }
    }
    flush();
    return events;
  }

  private addSubnegotiationByte(byte: number): void {
    if (this.sbDropped) return;
    this.sbBuffer.push(byte);
    if (this.sbBuffer.length > MAX_SUBNEGOTIATION) {
      this.sbDropped = true;
      this.sbBuffer = [];
    }
  }

  private resetSubnegotiation(): void {
    this.sbBuffer = [];
    this.sbDropped = false;
  }
}
