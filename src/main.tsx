import { render } from "preact";
import "./styles.css";
import { App } from "./App";
import { PopoutApp } from "./components/PopoutApp";

const params = new URLSearchParams(window.location.search);
const isPopout = params.get("popout") === "1";

render(isPopout ? <PopoutApp /> : <App />, document.getElementById("app")!);
