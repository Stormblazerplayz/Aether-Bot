// A small JSON value: strict parsing (RFC 8259, depth-limited, valid UTF-8 only) and compact output.
#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace aether {

class Json {
public:
    enum class Type { Null, Bool, Number, String, Array, Object };

    Json() = default;
    Json(bool v) : type_(Type::Bool), bool_(v) {}
    Json(int v) : type_(Type::Number), num_(v), int_(v), is_int_(true) {}
    Json(long long v) : type_(Type::Number), num_(static_cast<double>(v)), int_(v), is_int_(true) {}
    Json(double v) : type_(Type::Number), num_(v) {}
    Json(const char* v) : type_(Type::String), str_(v) {}
    Json(std::string v) : type_(Type::String), str_(std::move(v)) {}
    Json(std::string_view v) : type_(Type::String), str_(v) {}

    static Json array() {
        Json j;
        j.type_ = Type::Array;
        return j;
    }
    static Json object() {
        Json j;
        j.type_ = Type::Object;
        return j;
    }

    Type type() const { return type_; }
    bool is_null() const { return type_ == Type::Null; }
    bool is_bool() const { return type_ == Type::Bool; }
    bool is_number() const { return type_ == Type::Number; }
    bool is_string() const { return type_ == Type::String; }
    bool is_array() const { return type_ == Type::Array; }
    bool is_object() const { return type_ == Type::Object; }

    const std::string& str() const { return str_; }  // empty unless a string
    bool boolean(bool fallback = false) const { return type_ == Type::Bool ? bool_ : fallback; }
    long long integer(long long fallback = 0) const {
        if (type_ != Type::Number) return fallback;
        return is_int_ ? int_ : static_cast<long long>(num_);
    }
    double number(double fallback = 0) const {
        if (type_ != Type::Number) return fallback;
        return is_int_ ? static_cast<double>(int_) : num_;
    }
    // True for any value Python would treat as truthy.
    bool truthy() const;

    // arrays
    const std::vector<Json>& items() const { return values_; }
    std::vector<Json>& items() { return values_; }
    void push(Json v) { values_.push_back(std::move(v)); }
    size_t size() const { return values_.size(); }

    // objects (insertion order is kept)
    const Json* find(std::string_view key) const;
    Json* find(std::string_view key);
    const Json& at(std::string_view key) const;  // a null value if missing
    std::string get_str(std::string_view key, std::string fallback = {}) const;
    Json& set(std::string_view key, Json value);
    void erase(std::string_view key);
    const std::vector<std::string>& keys() const { return keys_; }

    std::string dump() const;
    static bool parse(std::string_view text, Json& out, std::string* error = nullptr);

private:
    void write(std::string& out) const;

    Type type_ = Type::Null;
    bool bool_ = false;
    double num_ = 0;
    long long int_ = 0;
    bool is_int_ = false;
    std::string str_;
    std::vector<std::string> keys_;  // objects: keys_[i] names values_[i]
    std::vector<Json> values_;
};

}  // namespace aether
