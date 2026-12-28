use std::cell::RefCell;
use std::collections::BTreeMap;
use starlark::{environment::{Globals, Module}, eval::Evaluator, syntax::{AstModule,Dialect}, values::OwnedFrozenValue};
use wasm_bindgen::prelude::*;

const TICKS: u64 = 10_000;
const HEAP: usize = 2 * 1024 * 1024;
const SOURCE_MAX: usize = 64 * 1024;
const INPUT_MAX: usize = 256 * 1024;
const RESULT_MAX: usize = 8 * 1024;
thread_local! {
    static CACHE: RefCell<BTreeMap<String, OwnedFrozenValue>> = RefCell::new(BTreeMap::new());
}
fn error(e: &dyn std::fmt::Display) -> JsValue { JsValue::from_str(&e.to_string()) }
fn budget(eval: &mut Evaluator) -> Result<(), JsValue> {
    eval.set_max_heap_size(HEAP).map_err(|e| error(&e))?;
    eval.set_max_tick_count(TICKS).map_err(|e| error(&e))?;
    eval.set_max_callstack_size(64).map_err(|e| error(&e))
}
fn check(eval: &Evaluator) -> Result<(), JsValue> {
    if eval.get_total_tick_count() > TICKS { return Err(JsValue::from_str("tick limit")); }
    if eval.heap().peak_allocated_bytes() + eval.frozen_heap().allocated_bytes() > HEAP { return Err(JsValue::from_str("heap limit")); }
    Ok(())
}
#[wasm_bindgen]
pub fn compile(id: &str, source: &str) -> Result<(), JsValue> {
    if id.len() > 128 || source.len() > SOURCE_MAX { return Err(JsValue::from_str("script too large")); }
    let ast = AstModule::parse("tool.star", source.to_owned(), &Dialect::Standard).map_err(|e| error(&e))?;
    let function = Module::with_temp_heap(|module| {
        {
            let mut eval = Evaluator::new(&module);
            budget(&mut eval)?;
            eval.eval_module(ast, &Globals::standard()).map_err(|e| error(&e))?;
            check(&eval)?;
        }
        module.freeze().map_err(|e| JsValue::from_str(&format!("{e:?}")))?.get("render").map_err(|e| error(&e))
    })?;
    CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.len() >= 32 && !cache.contains_key(id) { return Err(JsValue::from_str("cache full")); }
        cache.insert(id.to_owned(), function);
        Ok(())
    })
}
#[wasm_bindgen]
pub fn evaluate(id: &str, context: &str) -> Result<String, JsValue> {
    if context.len() > INPUT_MAX { return Err(JsValue::from_str("context too large")); }
    let context: serde_json::Value = serde_json::from_str(context).map_err(|e| error(&e))?;
    let function = CACHE.with(|cache| cache.borrow().get(id).cloned()).ok_or_else(|| JsValue::from_str("script not registered"))?;
    Module::with_temp_heap(|module| {
        let mut eval = Evaluator::new(&module);
        budget(&mut eval)?;
        let ctx = module.frozen_heap().alloc(context).to_value();
        module.frozen_heap().add_reference(function.owner());
        // The module holds a reference to the frozen function heap for the duration of evaluation.
        let f = unsafe { function.unchecked_frozen_value() }.to_value();
        let result = eval.eval_function(f, &[ctx], &[]).map_err(|e| error(&e))?;
        check(&eval)?;
        let output = result.to_json().map_err(|e| error(&e))?;
        if output.len() > RESULT_MAX { return Err(JsValue::from_str("result too large")); }
        Ok(output)
    })
}
#[wasm_bindgen]
pub fn dispose(id: &str) { CACHE.with(|cache| { cache.borrow_mut().remove(id); }); }
