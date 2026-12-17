import { isMainModule } from "./main.js";
import { runOffline } from "./offline-command.js";
export { runOffline };

if (isMainModule(import.meta.url)) {
  runOffline(process.argv.slice(2)).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
