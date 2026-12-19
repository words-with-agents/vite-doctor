// Its own entry keeps compiler-sfc out of every chunk that does not parse a Vue file. A namespace
// import is the only form that keeps CommonJS exports when this chunk is loaded with `require`.
import * as compilerSfc from "@vue/compiler-sfc";

export default compilerSfc;
