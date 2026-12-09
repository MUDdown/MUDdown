export const IAC = 255;
export const DONT = 254;
export const DO = 253;
export const WONT = 252;
export const WILL = 251;
export const SB = 250;
export const GA = 249;
export const NOP = 241;
export const SE = 240;
export const EOR = 239;

export const OPT_ECHO = 1;
export const OPT_SGA = 3;
export const OPT_TTYPE = 24;
export const OPT_EOR = 25;
export const OPT_NAWS = 31;
export const OPT_NEW_ENVIRON = 39;
export const OPT_CHARSET = 42;

export const TELNET_CLIENT_NAME = "MUDdown";
export const TELNET_CLIENT_VERSION = "0.1.0";
export const TELNET_TERMINAL_TYPE = "XTERM-TRUECOLOR";

export const MAX_SUBNEGOTIATION = 65536;

export const MARKDOWN_OSC = 67;
export const MARKDOWN_VARIABLE = "MARKDOWN";
export const MARKDOWN_VERSION = 1;
export const MAX_MARKDOWN_NAMES = 64;
export const MAX_MARKDOWN_OSC_DATA = 250;
/** On and off sequences kept for the end of one line; past this, a new one replaces the last. */
export const MAX_WAITING = 16;
