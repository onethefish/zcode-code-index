package com.example.shop

import com.example.util.Strings
import com.example.util.*
import com.example.util.Logger as Log
import com.example.util.Text.trim

/**
 * Order service. Handles orders end to end.
 */
@Deprecated("legacy")
open class OrderService<T : BaseEntity>(
    val name: String,
    private var maxItems: Int,
    plain: Int
) : BaseService(Log), OrderHandler, Auditable {
    companion object {
        const val DEFAULT_LIMIT = 100

        fun create(): OrderService<String> = OrderService("default", 10, 0)
    }

    object Registry {
        val instances: MutableList<OrderService<*>> = mutableListOf()
    }

    private val repo: Repository<T> = Repository()
    var count: Int = 0

    init {
        require(plain >= 0)
    }

    constructor() : this("default", 10, 0)

    constructor(name: String, max: Int) : super(name)

    /**
     * Processes an order.
     */
    override fun process(orderId: String, vararg extra: String): List<T> {
        helper(orderId)
        this.validate(orderId)
        repo.find(orderId)?.orElse(null)
        Log.info(orderId)
        Strings.trim(orderId)
        trim(orderId)
        Widget(orderId)
        Outer.Inner(orderId)
        val computed = cache[orderId] as String
        val local = 1
        list.forEach { item ->
            transform(item)
        }
        return items.map { it }
    }

    abstract fun validate(orderId: String)

    fun String.tag(): String = trim(this)

    class Nested {
        fun ping() {}
    }

    interface Handler {
        fun handle(order: Order)
    }
}

object Singleton {
    val value = 1
}

enum class Status(val code: Int) {
    NEW(0),
    PAID(1);

    fun label(): String = name
}

sealed class Shape {
    data class Circle(val radius: Double) : Shape()
}

typealias TextHandler = (String) -> Unit

val globalLimit = 10
var globalCount = 0
const val GLOBAL_NAME = "shop"

fun topLevel(order: Order): Int {
    helper(order)
    return baseHelper(order)
}

private fun baseHelper(order: Order): Int = 1
