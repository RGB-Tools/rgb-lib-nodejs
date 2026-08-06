%module rgblib
%{
#include "./rgb-lib/bindings/c-ffi/rgblib.hpp"
%}

%typemap(out) CResult %{
    switch ($1.result) {
        case CResultValue::Ok:
            $result = SWIG_NewPointerObj((new COpaqueStruct(static_cast< const COpaqueStruct& >($1.inner))), SWIGTYPE_p_COpaqueStruct, SWIG_POINTER_OWN |  0 );
            break;
        case CResultValue::Err:
            SWIG_V8_Raise((const char*) $1.inner.ptr);
            break;
    }
%}

%typemap(out) CResultString %{
    switch ($1.result) {
        case CResultValue::Ok:
            if ($1.inner == nullptr) {
                $result = v8::Null(v8::Isolate::GetCurrent());
            } else {
                $result = v8::String::NewFromUtf8(args.GetIsolate(), (const char*) $1.inner).ToLocalChecked();
                delete ($1.inner);
            }
            break;
        case CResultValue::Err:
            SWIG_V8_Raise((const char*) $1.inner);
            break;
    }
%}

%include "./rgb-lib/bindings/c-ffi/rgblib.hpp"
