#!/usr/bin/env python3
"""
Oddiy terminal kalkulyatori
Ishlatish: python calculator.py
"""

import sys


def add(x, y):
    return x + y


def subtract(x, y):
    return x - y


def multiply(x, y):
    return x * y


def divide(x, y):
    if y == 0:
        return "Xato: Nolga bo'lish mumkin emas!"
    return x / y


def power(x, y):
    return x ** y


def modulo(x, y):
    if y == 0:
        return "Xato: Nolga bo'lish mumkin emas!"
    return x % y


operations = {
    '1': ('+', add),
    '2': ('-', subtract),
    '3': ('*', multiply),
    '4': ('/', divide),
    '5': ('^', power),
    '6': ('%', modulo),
}


def get_number(prompt):
    while True:
        try:
            return float(input(prompt))
        except ValueError:
            print("Xato: Iltimos, to'g'ri son kiriting!")


def main():
    print("=" * 40)
    print("      PYTHON KALKULYATOR")
    print("=" * 40)
    print("Amallar:")
    print("  1. Qo'shish (+)")
    print("  2. Ayirish (-)")
    print("  3. Ko'paytirish (*)")
    print("  4. Bo'lish (/)")
    print("  5. Daraja (^)")
    print("  6. Qoldiq (%)")
    print("  0. Chiqish")
    print("-" * 40)

    while True:
        choice = input("\nAmalni tanlang (0-6): ").strip()

        if choice == '0':
            print("Kalkulyator yopilmoqda... Xayr!")
            break

        if choice not in operations:
            print("Xato: Noto'g'ri tanlov! 0-6 oralig'ida son kiriting.")
            continue

        symbol, func = operations[choice]
        x = get_number("Birinchi son: ")
        y = get_number("Ikkinchi son: ")

        result = func(x, y)
        print(f"Natija: {x} {symbol} {y} = {result}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n\nDastur to'xtatildi. Xayr!")
        sys.exit(0)