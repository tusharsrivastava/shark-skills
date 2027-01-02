# Launch recipe: Other languages

Part of `shark:debug-rca` › "Launch: one test under the debugger". Read the general recipe there first.

The server also has adapters for Go, Rust, Ruby, Java, .NET and C/C++. The recipe is the same: the project
interpreter or the debug build, one test, one process. Logpoints do not work in Java and .NET. Ruby does not stop
on uncaught exceptions by default.

Rust, C and C++ use CodeLLDB, which comes with the server as an optional npm package for the platform. If the server
says "CodeLLDB not found", run `/shark:doctor`: it shows the server version and the state of the adapter, and it gives the fix when npx left out
the package.
